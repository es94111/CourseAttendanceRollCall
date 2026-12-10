import fs, {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Prisma } from "@prisma/client"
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
  type SpooledErrorEvent,
  sanitizeForDatabase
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

function postgresWriteError(message: string, code: string, sqlState: string) {
  return new Prisma.PrismaClientKnownRequestError(message, {
    code,
    clientVersion: Prisma.prismaVersion.client,
    meta: { driverAdapterError: { cause: { originalCode: sqlState } } }
  })
}

function shortenNextSpoolWrite() {
  const writeSync = fs.writeSync
  vi.spyOn(fs, "writeSync").mockImplementationOnce((fd, data) =>
    writeSync(fd, Buffer.from(data).subarray(0, 8))
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  directory = mkdtempSync(join(tmpdir(), "rollcall-spool-unit-"))
  process.env.EVENT_SPOOL_DIR = directory
  resetEventSpoolForTests()
})

afterEach(() => {
  vi.restoreAllMocks()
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

  it.each([
    ["an immediate rollback", false],
    ["a rollback retry", true]
  ] as const)(
    "refuses a partially written event and keeps surrounding events after %s",
    async (_scenario, retryRollback) => {
      const first = errorEvent(1)
      const next = errorEvent(3)
      expect(enqueueSpooledEvent("error-event", first)).toBe(true)

      shortenNextSpoolWrite()
      if (retryRollback) {
        vi.spyOn(fs, "ftruncateSync").mockImplementationOnce(() => {
          throw new Error("temporary truncate failure")
        })
      }
      expect(enqueueSpooledEvent("error-event", errorEvent(2))).toBe(false)
      expect(enqueueSpooledEvent("error-event", next)).toBe(true)

      await flushEventSpool()

      expect(writtenErrorEvents().map((row) => row.id)).toEqual([first.id, next.id])
      expect(loggerMock.logger.error).not.toHaveBeenCalledWith(
        "event_spool_unreadable_line",
        expect.anything()
      )
      expect(pendingFiles()).toEqual([])
    }
  )

  it("retries a partial file's rollback on the timer when no more events arrive", async () => {
    vi.useFakeTimers()
    const saved = errorEvent(1)
    expect(enqueueSpooledEvent("error-event", saved)).toBe(true)
    shortenNextSpoolWrite()
    const truncateFailure = () => {
      throw new Error("temporary truncate failure")
    }
    vi.spyOn(fs, "ftruncateSync")
      .mockImplementationOnce(truncateFailure)
      .mockImplementationOnce(truncateFailure)
    expect(enqueueSpooledEvent("error-event", errorEvent(2))).toBe(false)

    await vi.advanceTimersByTimeAsync(1_000)
    expect(prismaMock.errorEvent.createMany).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1_000)
    expect(writtenErrorEvents().map((row) => row.id)).toEqual([saved.id])
    expect(pendingFiles()).toEqual([])
  })

  it("rolls back a partial write where an append-mode file cannot be truncated", async () => {
    const first = errorEvent(1)
    const next = errorEvent(3)
    expect(enqueueSpooledEvent("error-event", first)).toBe(true)
    shortenNextSpoolWrite()
    // Windows 不允許截斷以附加模式開啟的檔案，改以路徑截斷後仍要移除不完整的那一行。
    // 只有第一次（附加模式的控制代碼）失敗；路徑截斷內部另開的控制代碼照常可截斷。
    vi.spyOn(fs, "ftruncateSync").mockImplementationOnce(() => {
      throw Object.assign(new Error("EPERM: operation not permitted, ftruncate"), {
        code: "EPERM"
      })
    })
    const truncateByPath = vi.spyOn(fs, "truncateSync")

    expect(enqueueSpooledEvent("error-event", errorEvent(2))).toBe(false)
    expect(enqueueSpooledEvent("error-event", next)).toBe(true)
    await flushEventSpool()

    expect(truncateByPath).toHaveBeenCalledTimes(1)
    expect(writtenErrorEvents().map((row) => row.id)).toEqual([first.id, next.id])
    expect(loggerMock.logger.error).not.toHaveBeenCalledWith(
      "event_spool_unreadable_line",
      expect.anything()
    )
    expect(pendingFiles()).toEqual([])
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

  it("keeps the next scheduled flush when it overlaps a slow write", async () => {
    vi.useFakeTimers()
    const first = errorEvent(0)
    const next = Array.from({ length: BATCH_ROWS }, (_, index) => errorEvent(index + 1))
    let finishWrite!: (result: { count: number }) => void
    const slowWrite = new Promise<{ count: number }>((resolve) => {
      finishWrite = resolve
    })
    prismaMock.errorEvent.createMany.mockReturnValueOnce(slowWrite)

    expect(enqueueSpooledEvent("error-event", first)).toBe(true)
    const running = flushEventSpool()
    for (const row of next) enqueueSpooledEvent("error-event", row)
    expect(pendingFiles()).toEqual([
      expect.stringMatching(/\.ready\.jsonl$/),
      expect.stringMatching(/\.ready\.jsonl$/)
    ])

    await vi.advanceTimersByTimeAsync(1_000)
    expect(prismaMock.errorEvent.createMany).toHaveBeenCalledTimes(1)
    finishWrite({ count: 1 })
    await running

    await vi.advanceTimersByTimeAsync(1_000)
    expect(prismaMock.errorEvent.createMany).toHaveBeenCalledTimes(2)
    expect(writtenErrorEvents().map((row) => row.id)).toEqual([first, ...next].map((row) => row.id))
    expect(pendingFiles()).toEqual([])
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

  it("writes older error files ahead of newer connection-block files", async () => {
    const queuedAt = Date.now() - 120_000
    const older = errorEvent(1)
    writeFileSync(
      join(directory, `error-event.${queuedAt}-4242-saved-000001.ready.jsonl`),
      `${JSON.stringify(older)}\n`
    )
    const oldest = errorEvent(2)
    const orphan = join(directory, "error-event.4242-orphan.open.jsonl")
    const lastWrite = new Date(queuedAt - 1)
    writeFileSync(orphan, `${JSON.stringify(oldest)}\n`)
    utimesSync(orphan, lastWrite, lastWrite)
    for (let index = 1; index <= MAX_BATCHES_PER_TICK; index += 1) {
      writeFileSync(
        join(directory, `block-audit.${queuedAt + index}-4242-saved-000002.ready.jsonl`),
        `${JSON.stringify(blockAudit(index))}\n`
      )
    }

    await flushEventSpool()

    expect(writtenErrorEvents().map((row) => row.id)).toEqual([oldest.id, older.id])
    expect(prismaMock.auditLog.createManyAndReturn).toHaveBeenCalledTimes(MAX_BATCHES_PER_TICK - 2)
    expect(pendingFiles()).toEqual([
      expect.stringMatching(/^block-audit\./),
      expect.stringMatching(/^block-audit\./)
    ])
  })

  it.each([
    ["database outage", new Error("db down")],
    ["pending enum migration", postgresWriteError("database enum value missing", "P2007", "22P02")]
  ] as const)(
    "keeps the file and retries the same records after a %s",
    async (_scenario, failure) => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date("2026-12-09T00:00:00Z"))
      const rows = [errorEvent(1), errorEvent(2)]
      for (const row of rows) enqueueSpooledEvent("error-event", row)
      prismaMock.errorEvent.createMany.mockRejectedValueOnce(failure)

      await flushEventSpool()
      expect(pendingFiles()).toEqual([expect.stringMatching(/\.ready\.jsonl$/)])
      expect(loggerMock.logger.error).toHaveBeenCalledWith(
        "event_spool_flush_failed",
        expect.objectContaining({ queue: "error-event", error: failure.message })
      )

      // 退避期間不會反覆打資料庫。
      await flushEventSpool()
      expect(prismaMock.errorEvent.createMany).toHaveBeenCalledTimes(1)
      expect(pendingFiles()).toHaveLength(1)

      vi.setSystemTime(new Date("2026-12-09T00:01:00Z"))
      await flushEventSpool()
      expect(prismaMock.errorEvent.createMany).toHaveBeenCalledTimes(2)
      // 重試送出的是同一批、同樣 id 的事件。
      const retried = prismaMock.errorEvent.createMany.mock.calls[1][0].data as Array<{
        id: string
      }>
      expect(retried.map((row) => row.id)).toEqual(rows.map((row) => row.id))
      expect(pendingFiles()).toHaveLength(0)
    }
  )

  it("sets aside rows the database rejects so the rest of the queue keeps draining", async () => {
    const good = [errorEvent(1), errorEvent(3)]
    const bad = errorEvent(2)
    enqueueSpooledEvent("error-event", good[0])
    enqueueSpooledEvent("error-event", bad)
    enqueueSpooledEvent("error-event", good[1])
    const later = errorEvent(4)
    enqueueSpooledEvent("block-audit", blockAudit(9))
    enqueueSpooledEvent("error-event", later)
    // 資料庫正常，但整批因為其中一筆而被拒；逐筆重寫時只有那一筆失敗。
    const stored: string[] = []
    prismaMock.errorEvent.createMany.mockImplementation(async (args: { data: unknown[] }) => {
      const ids = (args.data as Array<{ id: string }>).map((row) => row.id)
      if (ids.includes(bad.id)) {
        throw postgresWriteError("untranslatable character", "P2039", "22P05")
      }
      stored.push(...ids)
      return { count: ids.length }
    })

    await flushEventSpool()

    expect(stored.sort()).toEqual([good[0].id, good[1].id, later.id].sort())
    // 原檔已處理完；拒收的那筆連同原因另存，不會再被當成待寫入的檔案。
    const files = pendingFiles()
    expect(files.filter((name) => name.endsWith(".ready.jsonl"))).toEqual([])
    const rejectedFiles = files.filter((name) => name.endsWith(".rejected.jsonl"))
    expect(rejectedFiles).toHaveLength(1)
    const saved = readFileSync(join(directory, rejectedFiles[0]), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
    expect(saved).toEqual([
      { row: expect.objectContaining({ id: bad.id }), error: "untranslatable character" }
    ])
    expect(loggerMock.logger.error).toHaveBeenCalledWith(
      "event_spool_rows_rejected",
      expect.objectContaining({ queue: "error-event", rows: 1 })
    )

    // 之後的事件照常寫入，拒收檔不會被重試。
    stored.length = 0
    const next = errorEvent(5)
    enqueueSpooledEvent("error-event", next)
    await flushEventSpool()
    expect(stored).toEqual([next.id])
    prismaMock.errorEvent.createMany.mockReset()
  })

  it("keeps the whole file pending when PostgreSQL runs out of disk space during row isolation", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-12-09T00:00:00Z"))
    const rows = [errorEvent(1), errorEvent(2)]
    for (const row of rows) enqueueSpooledEvent("error-event", row)
    prismaMock.errorEvent.createMany
      .mockRejectedValueOnce(
        new Prisma.PrismaClientValidationError("invalid input value", {
          clientVersion: Prisma.prismaVersion.client
        })
      )
      .mockResolvedValueOnce({ count: 1 })
      .mockRejectedValueOnce(postgresWriteError("disk full", "P2039", "53100"))

    await flushEventSpool()

    const files = pendingFiles()
    expect(files.filter((name) => name.endsWith(".ready.jsonl"))).toHaveLength(1)
    expect(files.filter((name) => name.endsWith(".rejected.jsonl"))).toEqual([])
    expect(prismaMock.errorEvent.createMany).toHaveBeenCalledTimes(3)
    expect(loggerMock.logger.error).toHaveBeenCalledWith(
      "event_spool_flush_failed",
      expect.objectContaining({ error: "disk full" })
    )

    vi.setSystemTime(new Date("2026-12-09T00:01:00Z"))
    await flushEventSpool()
    expect(prismaMock.errorEvent.createMany).toHaveBeenLastCalledWith({
      data: rows.map((row) => expect.objectContaining({ id: row.id })),
      skipDuplicates: true
    })
    expect(pendingFiles()).toHaveLength(0)
  })

  it("replaces characters PostgreSQL cannot store instead of failing the whole batch", async () => {
    const nul = String.fromCharCode(0)
    const loneSurrogate = String.fromCharCode(0xd800)
    const replacement = String.fromCharCode(0xfffd)
    const emoji = String.fromCodePoint(0x1f600)
    const row = {
      ...errorEvent(1),
      sessionId: "abc" + nul + "def",
      message: "bad" + loneSurrogate + "text " + emoji,
      context: { ["key" + nul]: ["x" + nul], when: "kept" }
    }
    enqueueSpooledEvent("error-event", row)

    await flushEventSpool()

    const data = prismaMock.errorEvent.createMany.mock.calls[0][0].data as Array<
      Record<string, unknown>
    >
    expect(data[0]).toMatchObject({
      sessionId: "abc" + replacement + "def",
      // 成對的 surrogate（表情符號）保持原樣。
      message: "bad" + replacement + "text " + emoji,
      context: { ["key" + replacement]: ["x" + replacement], when: "kept" }
    })
    expect(sanitizeForDatabase({ at: new Date(0), n: 1, ok: null })).toEqual({
      at: new Date(0),
      n: 1,
      ok: null
    })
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

  it("retries an orphan takeover until the file is old enough and can be renamed", async () => {
    vi.useFakeTimers()
    const left = errorEvent(7)
    const orphan = join(directory, "error-event.4242-deadbeef.open.jsonl")
    writeFileSync(orphan, `${JSON.stringify(left)}\n`)
    const lastWrite = new Date(Date.now() - 59_500)
    utimesSync(orphan, lastWrite, lastWrite)

    await flushEventSpool()
    expect(prismaMock.errorEvent.createMany).not.toHaveBeenCalled()

    vi.spyOn(fs, "renameSync").mockImplementationOnce(() => {
      throw new Error("temporary rename failure")
    })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(prismaMock.errorEvent.createMany).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1_000)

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
