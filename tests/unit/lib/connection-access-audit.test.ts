import { beforeEach, describe, expect, it, vi } from "vitest"

const auditMock = vi.hoisted(() => ({ writeAuditLogBestEffort: vi.fn(async () => undefined) }))
const loggerMock = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn() }))

vi.mock("@/lib/audit", () => auditMock)
vi.mock("@/lib/logger", () => ({ logger: loggerMock }))
vi.mock("@/lib/prisma", () => ({ prisma: {} }))

import {
  type ConnectionIdentity,
  recordConnectionAccessBlock,
  resetConnectionBlockAuditThrottle
} from "@/lib/connection-access"

// 被封鎖的來源不需登入就能重複觸發封鎖，稽核紀錄又保留兩年；這裡確認封鎖稽核
// 的寫入量有界，而且「該留卻沒留」的情況會在檔案日誌留痕。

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

beforeEach(() => {
  vi.clearAllMocks()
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
  })

  it("keeps one audit row per source and rule per minute", async () => {
    for (let i = 0; i < 25; i++) {
      await recordConnectionAccessBlock(identity("203.0.113.10"), blockedBy("rule-1"))
    }
    expect(auditMock.writeAuditLogBestEffort).toHaveBeenCalledTimes(1)
    // 同一來源重複被擋是預期中的去重，不需要告警。
    expect(loggerMock.warn).not.toHaveBeenCalled()

    // 不同來源、同一來源命中不同規則，各自留一筆。
    await recordConnectionAccessBlock(identity("203.0.113.11"), blockedBy("rule-1"))
    await recordConnectionAccessBlock(identity("203.0.113.10"), blockedBy("rule-2"))
    await recordConnectionAccessBlock(identity("203.0.113.10"), blockedBy(null))
    expect(auditMock.writeAuditLogBestEffort).toHaveBeenCalledTimes(4)
  })

  it("treats requests without a known source as one source", async () => {
    for (let i = 0; i < 10; i++) {
      await recordConnectionAccessBlock(identity(null), blockedBy(null))
    }
    expect(auditMock.writeAuditLogBestEffort).toHaveBeenCalledTimes(1)
  })

  it("does not let IPv6 address rotation inside one /64 create new sources", async () => {
    for (let i = 0; i < 50; i++) {
      await recordConnectionAccessBlock(
        identity(`2001:db8:1:2::${(i + 1).toString(16)}`),
        blockedBy("rule-1")
      )
    }
    expect(auditMock.writeAuditLogBestEffort).toHaveBeenCalledTimes(1)
  })

  it("caps rows site-wide and logs once when rows that should exist are skipped", async () => {
    for (let i = 0; i < 320; i++) {
      await recordConnectionAccessBlock(
        identity(`198.51.${Math.floor(i / 250)}.${i % 250}`),
        blockedBy("rule-1")
      )
    }
    expect(auditMock.writeAuditLogBestEffort).toHaveBeenCalledTimes(300)
    // 超過全站上限而略過的紀錄要留下告警，但每分鐘只記一行。
    expect(loggerMock.warn).toHaveBeenCalledTimes(1)
    expect(loggerMock.warn).toHaveBeenCalledWith(
      "connection_block_audit_throttled",
      expect.objectContaining({
        suppressedBy: "global_limit",
        globalLimit: 300,
        ipAddress: "198.51.1.50",
        ruleId: "rule-1"
      })
    )
  })

  it("does not spend a source's slot when the site-wide cap rejects it", async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(0)
      for (let i = 0; i < 300; i++) {
        await recordConnectionAccessBlock(
          identity(`10.${Math.floor(i / 250)}.0.${i % 250}`),
          blockedBy(null)
        )
      }
      expect(auditMock.writeAuditLogBestEffort).toHaveBeenCalledTimes(300)

      // 全站額度用完時被擋下的來源……
      vi.setSystemTime(59_000)
      await recordConnectionAccessBlock(identity("203.0.113.77"), blockedBy("rule-1"))
      expect(auditMock.writeAuditLogBestEffort).toHaveBeenCalledTimes(300)

      // ……在全站視窗重置後立刻留得下紀錄，不會因為剛才那次而再被自己的去重擋一分鐘。
      vi.setSystemTime(61_000)
      await recordConnectionAccessBlock(identity("203.0.113.77"), blockedBy("rule-1"))
      expect(auditMock.writeAuditLogBestEffort).toHaveBeenCalledTimes(301)
    } finally {
      vi.useRealTimers()
    }
  })
})
