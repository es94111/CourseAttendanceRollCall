import { beforeEach, describe, expect, it, vi } from "vitest"

const auditMock = vi.hoisted(() => ({
  writeAuditLogBestEffort: vi.fn(async (_input: { id?: string }): Promise<unknown> => ({}))
}))
const loggerMock = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn() }))
// 暫存佇列本身在 event-spool.test.ts 驗證；這裡只確認每一次封鎖不是即時寫入就是進了佇列。
const spoolMock = vi.hoisted(() => {
  let sequence = 0
  const enqueue = vi.fn((_queue: string, _row: { id: string }) => true)
  return {
    enqueueSpooledEvent: enqueue,
    // 與 enqueueSpooledEvent 連動：true → "ok"，false → "failed"。
    enqueueSpooledEventWithStatus: vi.fn((queue: string, row: { id: string }) =>
      enqueue(queue, row) ? "ok" : "failed"
    ),
    newEventIdentity: vi.fn(() => {
      sequence += 1
      return { id: `audit-${sequence}`, occurredAt: "2026-12-09T00:00:00.000Z" }
    })
  }
})

vi.mock("@/lib/audit", () => auditMock)
vi.mock("@/lib/logger", () => ({ logger: loggerMock }))
vi.mock("@/lib/prisma", () => ({ prisma: {} }))
// 只替換佇列與 id 產生；移除無法保存字元的處理沿用正式實作。
vi.mock("@/lib/event-spool", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/event-spool")>()),
  ...spoolMock
}))

import {
  type ConnectionIdentity,
  recordConnectionAccessBlock,
  resetConnectionBlockAuditThrottle
} from "@/lib/connection-access"

// 每一次連線封鎖都要留下稽核紀錄。被封鎖的來源不需登入就能重複觸發封鎖，所以這裡
// 確認兩件事：沒有任何一次封鎖被略過或去重；超出即時寫入額度的部分改走分批寫入，
// 資料庫不會承受與請求數等量的單筆寫入。

function identity(ipAddress: string | null): ConnectionIdentity {
  return { ipAddress, ipCountry: "US", userAgent: "vitest", path: "/api/attendance" }
}

function blockedBy(ruleId: string | null) {
  return {
    allowed: false as const,
    reason: ruleId ? "命中封鎖規則" : "此連線來源不在允許清單內",
    rule: ruleId
      ? ({
          id: ruleId,
          action: "block",
          targetType: "ip",
          value: "203.0.113.0/24",
          note: null
        } as never)
      : null
  }
}

function recordedIds() {
  return [
    ...auditMock.writeAuditLogBestEffort.mock.calls.map((call) => call[0].id),
    ...spoolMock.enqueueSpooledEvent.mock.calls.map((call) => call[1].id)
  ]
}

beforeEach(() => {
  vi.clearAllMocks()
  auditMock.writeAuditLogBestEffort.mockResolvedValue({})
  spoolMock.enqueueSpooledEvent.mockReturnValue(true)
  resetConnectionBlockAuditThrottle()
})

describe("recordConnectionAccessBlock", () => {
  it("does nothing for an allowed connection", async () => {
    await recordConnectionAccessBlock(identity("203.0.113.10"), {
      allowed: true,
      reason: null,
      rule: null
    })
    expect(auditMock.writeAuditLogBestEffort).not.toHaveBeenCalled()
    expect(spoolMock.enqueueSpooledEvent).not.toHaveBeenCalled()
  })

  it("writes the sanitized target when a block is saved immediately", async () => {
    await recordConnectionAccessBlock(
      { ...identity("203.0.113.10"), userAgent: `before${String.fromCharCode(0xd800)}after` },
      blockedBy(null)
    )

    expect(auditMock.writeAuditLogBestEffort).toHaveBeenCalledWith(
      expect.objectContaining({ target: expect.objectContaining({ userAgent: "before�after" }) })
    )
  })

  it("records every block from the same source and rule, without de-duplicating", async () => {
    for (let i = 0; i < 25; i++) {
      await recordConnectionAccessBlock(identity("203.0.113.10"), blockedBy("rule-1"))
    }
    expect(auditMock.writeAuditLogBestEffort).toHaveBeenCalledTimes(25)
    expect(new Set(recordedIds()).size).toBe(25)
    expect(auditMock.writeAuditLogBestEffort).toHaveBeenLastCalledWith(
      expect.objectContaining({
        eventType: "connection_access_block",
        actorEmail: "system",
        reason: "命中封鎖規則",
        target: expect.objectContaining({
          ipAddress: "203.0.113.10",
          path: "/api/attendance",
          matchedRule: expect.objectContaining({ id: "rule-1" })
        })
      })
    )
    expect(loggerMock.warn).not.toHaveBeenCalled()
  })

  it("records blocks that have no known source or matched rule", async () => {
    for (let i = 0; i < 10; i++) {
      await recordConnectionAccessBlock(identity(null), blockedBy(null))
    }
    expect(auditMock.writeAuditLogBestEffort).toHaveBeenCalledTimes(10)
  })

  it("defers blocks past the direct-write budget to the queue and keeps every one", async () => {
    for (let i = 0; i < 320; i++) {
      await recordConnectionAccessBlock(
        identity(`198.51.${Math.floor(i / 250)}.${i % 250}`),
        blockedBy("rule-1")
      )
    }
    // 即時寫入每分鐘 300 筆，其餘 20 筆進佇列分批寫入；320 筆各有自己的 id。
    expect(auditMock.writeAuditLogBestEffort).toHaveBeenCalledTimes(300)
    expect(spoolMock.enqueueSpooledEvent).toHaveBeenCalledTimes(20)
    expect(new Set(recordedIds()).size).toBe(320)
    expect(spoolMock.enqueueSpooledEvent).toHaveBeenCalledWith(
      "block-audit",
      expect.objectContaining({
        eventType: "connection_access_block",
        actorId: null,
        actorEmail: "system",
        occurredAt: expect.any(String),
        reason: "命中封鎖規則",
        target: expect.objectContaining({
          ipAddress: "198.51.1.50",
          matchedRule: expect.objectContaining({ id: "rule-1" })
        })
      })
    )
    // 改走分批寫入每分鐘只通知一行。
    expect(loggerMock.warn).toHaveBeenCalledTimes(1)
    expect(loggerMock.warn).toHaveBeenCalledWith(
      "connection_block_audit_deferred",
      expect.objectContaining({ directLimit: 300, ipAddress: "198.51.1.50", ruleId: "rule-1" })
    )
  })

  it("writes directly again once the budget window has passed", async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(0)
      for (let i = 0; i < 305; i++) {
        await recordConnectionAccessBlock(identity("203.0.113.77"), blockedBy("rule-1"))
      }
      expect(auditMock.writeAuditLogBestEffort).toHaveBeenCalledTimes(300)
      expect(spoolMock.enqueueSpooledEvent).toHaveBeenCalledTimes(5)

      vi.setSystemTime(61_000)
      await recordConnectionAccessBlock(identity("203.0.113.77"), blockedBy("rule-1"))
      expect(auditMock.writeAuditLogBestEffort).toHaveBeenCalledTimes(301)
      expect(spoolMock.enqueueSpooledEvent).toHaveBeenCalledTimes(5)
    } finally {
      vi.useRealTimers()
    }
  })

  it("queues the same record when the direct write fails", async () => {
    auditMock.writeAuditLogBestEffort.mockResolvedValue(null)
    await recordConnectionAccessBlock(identity("203.0.113.10"), blockedBy("rule-1"))

    const attempted = auditMock.writeAuditLogBestEffort.mock.calls[0][0]
    expect(spoolMock.enqueueSpooledEvent).toHaveBeenCalledTimes(1)
    // 補寫用的是同一個 id，資料庫其實已寫入時也不會變成兩筆。
    expect(spoolMock.enqueueSpooledEvent).toHaveBeenCalledWith(
      "block-audit",
      expect.objectContaining({ id: attempted.id })
    )
  })

  it("writes directly when the queue cannot take an over-budget block", async () => {
    spoolMock.enqueueSpooledEvent.mockReturnValue(false)
    for (let i = 0; i < 303; i++) {
      await recordConnectionAccessBlock(identity("203.0.113.10"), blockedBy("rule-1"))
    }
    // 佇列寫不進去時不能把封鎖當作已留下紀錄：超出額度的 3 筆退回即時寫入。
    expect(auditMock.writeAuditLogBestEffort).toHaveBeenCalledTimes(303)
  })
})
