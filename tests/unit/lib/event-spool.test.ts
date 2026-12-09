import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const prismaMock = vi.hoisted(() => ({
  errorEvent: { createMany: vi.fn(async (_args: { data: unknown[] }) => ({ count: 0 })) },
  auditLog: {
    createManyAndReturn: vi.fn(async (args: { data: unknown[] }) => args.data)
  }
}))
const loggerMock = vi.hoisted(() => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
  auditLogger: { error: vi.fn(), info: vi.fn() }
}))

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))
vi.mock("@/lib/logger", () => loggerMock)

import {
  BATCH_ROWS,
  enqueueSpooledEvent,
  flushEventSpool,
  MAX_BATCHES_PER_TICK,
  newEventIdentity,
  resetEventSpoolForTests,
  type SpooledAuditLog,
  type SpooledErrorEvent
} from "@/lib/event-spool"

// 暫存佇列使用真實的檔案系統（系統暫存目錄），只把資料庫換成 mock：確認事件在寫入
// 資料庫之前已經落地、分批與節流照設定進行，而且任何失敗都不會讓事件消失。

let directory: string
const previousDirectory = process.env.EVENT_SPOOL_DIR

function errorEvent(index: number): SpooledErrorEvent {
  return {
    ...newEventIdentity(),
    code: "AUTH_REQUIRED",
    severity: "info",
    httpStatus: 401,
    message: `請先登入 ${index}`,
    path: "/api/courses",
    method: "GET",
    courseId: null,
    sessionId: null,
    studentId: null,
    userId: null,
    userEmail: null,
    ipAddress: "203.0.113.10",
    ipCountry: null,
    userAgent: null,
    context: { index }
  }
}

function blockAudit(index: number): SpooledAuditLog {
  return {
    ...newEventIdentity(),
    eventType: "connection_access_block",
    actorId: null,
    actorEmail: "system",
    target: { ipAddress: `198.51.100.${index}`, matchedRule: null },
    reason: "此連線來源已被封鎖",
    ipAddress: null,
    userAgent: null
  }
}

function writtenErrorEvents() {
  return prismaMock.errorEvent.createMany.mock.calls.flatMap(
    (call) => call[0].data as Array<{ id: string }>
  )
}

function pendingFiles() {
  return readdirSync(directory)
}

beforeEach(() => {
  vi.clearAllMocks()
  directory = mkdtempSync(join(tmpdir(), "rollcall-spool-unit-"))
  process.env.EVENT_SPOOL_DIR = directory
  resetEventSpoolForTests()
})

afterEach(() => {
  vi.useRealTimers()
  resetEventSpoolForTests()
  process.env.EVENT_SPOOL_DIR = previousDirectory
  rmSync(directory, { recursive: true, force: true })
})

describe("event spool", () => {
  it("has the event on disk before any database write happens", () => {
    const row = errorEvent(1)
    expect(enqueueSpooledEvent("error-event", row)).toBe(true)

    expect(prismaMock.errorEvent.createMany).not.toHaveBeenCalled()
    expect(pendingFiles()).toHaveLength(1)
  })

  it("writes queued events in one batch, keeps their id and occurrence time, and removes the file", async () => {
    const rows = [errorEvent(1), errorEvent(2), errorEvent(3)]
    for (const row of rows) enqueueSpooledEvent("error-event", row)

    await flushEventSpool()

    expect(prismaMock.errorEvent.createMany).toHaveBeenCalledTimes(1)
    const args = prismaMock.errorEvent.createMany.mock.calls[0][0] as {
      data: Array<Record<string, unknown>>
      skipDuplicates: boolean
    }
    // 重複處理同一個檔案時不會產生重複紀錄。
    expect(args.skipDuplicates).toBe(true)
    expect(args.data.map((item) => item.id)).toEqual(rows.map((row) => row.id))
    expect(args.data[0]).toMatchObject({
      code: "AUTH_REQUIRED",
      message: "請先登入 1",
      // 資料庫會以寫入當下的時間作為 createdAt；實際發生時間留在 context。
      context: { index: 1, occurredAt: rows[0].occurredAt }
    })
    expect(args.data[0]).not.toHaveProperty("createdAt")
    expect(args.data[0]).not.toHaveProperty("occurredAt")
    expect(pendingFiles()).toHaveLength(0)
  })

  it("splits a burst into fixed-size batches", async () => {
    const total = BATCH_ROWS * 2 + 50
    for (let i = 0; i < total; i++) enqueueSpooledEvent("error-event", errorEvent(i))

    await flushEventSpool()

    const sizes = prismaMock.errorEvent.createMany.mock.calls.map((call) => call[0].data.length)
    expect(sizes).toEqual([BATCH_ROWS, BATCH_ROWS, 50])
    expect(new Set(writtenErrorEvents().map((row) => row.id)).size).toBe(total)
  })

  it("limits how many batches reach the database per run and finishes the rest later", async () => {
    const total = BATCH_ROWS * (MAX_BATCHES_PER_TICK + 2)
    for (let i = 0; i < total; i++) enqueueSpooledEvent("error-event", errorEvent(i))

    await flushEventSpool()
    expect(prismaMock.errorEvent.createMany).toHaveBeenCalledTimes(MAX_BATCHES_PER_TICK)
    expect(pendingFiles()).toHaveLength(2)

    await flushEventSpool()
    expect(prismaMock.errorEvent.createMany).toHaveBeenCalledTimes(MAX_BATCHES_PER_TICK + 2)
    expect(pendingFiles()).toHaveLength(0)
    // 尖峰的每一筆事件最後都寫入了，沒有任何一筆被略過。
    expect(new Set(writtenErrorEvents().map((row) => row.id)).size).toBe(total)
  })

  it("keeps the file when the database write fails and writes it once the database is back", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-12-09T00:00:00Z"))
    const rows = [errorEvent(1), errorEvent(2)]
    for (const row of rows) enqueueSpooledEvent("error-event", row)
    prismaMock.errorEvent.createMany.mockRejectedValueOnce(new Error("db down"))

    await flushEventSpool()
    expect(pendingFiles()).toHaveLength(1)
    expect(loggerMock.logger.error).toHaveBeenCalledWith(
      "event_spool_flush_failed",
      expect.objectContaining({ queue: "error-event", error: "db down" })
    )

    // 退避期間不會反覆打資料庫。
    await flushEventSpool()
    expect(prismaMock.errorEvent.createMany).toHaveBeenCalledTimes(1)
    expect(pendingFiles()).toHaveLength(1)

    vi.setSystemTime(new Date("2026-12-09T00:01:00Z"))
    await flushEventSpool()
    expect(prismaMock.errorEvent.createMany).toHaveBeenCalledTimes(2)
    // 重試送出的是同一批、同樣 id 的事件。
    const retried = prismaMock.errorEvent.createMany.mock.calls[1][0].data as Array<{ id: string }>
    expect(retried.map((row) => row.id)).toEqual(rows.map((row) => row.id))
    expect(pendingFiles()).toHaveLength(0)
  })

  it("writes connection-block audits through the audit table and the audit file copy", async () => {
    const rows = [blockAudit(1), blockAudit(2)]
    for (const row of rows) enqueueSpooledEvent("block-audit", row)

    await flushEventSpool()

    expect(prismaMock.auditLog.createManyAndReturn).toHaveBeenCalledTimes(1)
    const args = prismaMock.auditLog.createManyAndReturn.mock.calls[0][0] as unknown as {
      data: Array<Record<string, unknown>>
      skipDuplicates: boolean
    }
    expect(args.skipDuplicates).toBe(true)
    expect(args.data).toHaveLength(2)
    expect(args.data[0]).toMatchObject({
      id: rows[0].id,
      eventType: "connection_access_block",
      actorEmail: "system",
      target: { ipAddress: "198.51.100.1", occurredAt: rows[0].occurredAt }
    })
    expect(args.data[0]).not.toHaveProperty("createdAt")
    expect(args.data[0]).not.toHaveProperty("occurredAt")
    // 資料庫確認寫入的每一筆都留下稽核檔案副本。
    expect(loggerMock.auditLogger.info).toHaveBeenCalledTimes(2)
    expect(prismaMock.errorEvent.createMany).not.toHaveBeenCalled()
  })

  it("takes over a file left behind by a process that is gone", async () => {
    const left = errorEvent(7)
    const orphan = join(directory, "error-event.4242-deadbeef.open.jsonl")
    writeFileSync(orphan, `${JSON.stringify(left)}\n`)
    const longAgo = new Date(Date.now() - 10 * 60_000)
    utimesSync(orphan, longAgo, longAgo)

    await flushEventSpool()

    expect(writtenErrorEvents().map((row) => row.id)).toEqual([left.id])
    expect(pendingFiles()).toHaveLength(0)
  })

  it("leaves another process's file alone while it may still be writing to it", async () => {
    const active = join(directory, "error-event.4242-deadbeef.open.jsonl")
    writeFileSync(active, `${JSON.stringify(errorEvent(8))}\n`)

    await flushEventSpool()

    expect(prismaMock.errorEvent.createMany).not.toHaveBeenCalled()
    expect(pendingFiles()).toEqual(["error-event.4242-deadbeef.open.jsonl"])
  })

  it("writes a sealed file that survived a restart", async () => {
    const survivor = errorEvent(9)
    writeFileSync(
      join(directory, "error-event.1796700000000-4242-deadbeef-000001.ready.jsonl"),
      `${JSON.stringify(survivor)}\n`
    )

    await flushEventSpool()

    expect(writtenErrorEvents().map((row) => row.id)).toEqual([survivor.id])
    expect(pendingFiles()).toHaveLength(0)
  })

  it("logs a half-written line instead of dropping it silently and still writes the rest", async () => {
    const good = errorEvent(10)
    writeFileSync(
      join(directory, "error-event.1796700000000-4242-deadbeef-000001.ready.jsonl"),
      `${JSON.stringify(good)}\n{"id":"cut-off","code":"AUTH_REQ`
    )

    await flushEventSpool()

    expect(writtenErrorEvents().map((row) => row.id)).toEqual([good.id])
    expect(loggerMock.logger.error).toHaveBeenCalledWith(
      "event_spool_unreadable_line",
      expect.objectContaining({ line: expect.stringContaining("cut-off") })
    )
  })

  it("does not touch the database when nothing is queued", async () => {
    await flushEventSpool()
    expect(prismaMock.errorEvent.createMany).not.toHaveBeenCalled()
    expect(prismaMock.auditLog.createManyAndReturn).not.toHaveBeenCalled()
  })

  it("reports failure instead of pretending the event was saved when the spool is unwritable", () => {
    // 把暫存目錄指到一個「檔案」底下：無法建立目錄，也無法寫入。
    const blocker = join(directory, "not-a-directory")
    writeFileSync(blocker, "x")
    process.env.EVENT_SPOOL_DIR = join(blocker, "spool")
    resetEventSpoolForTests()

    expect(enqueueSpooledEvent("error-event", errorEvent(11))).toBe(false)
    expect(loggerMock.logger.error).toHaveBeenCalledWith(
      "event_spool_write_failed",
      expect.objectContaining({ queue: "error-event" })
    )
  })
})
