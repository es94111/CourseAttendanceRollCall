import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  query: vi.fn(),
  execute: vi.fn(),
  createAudit: vi.fn(),
  auditInfo: vi.fn(),
  loggerWarn: vi.fn(),
  turnstileDeleteMany: vi.fn(async () => ({ count: 0 }))
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: mocks.transaction,
    verificationToken: { deleteMany: mocks.turnstileDeleteMany }
  }
}))
vi.mock("@/lib/logger", () => ({
  auditLogger: { info: mocks.auditInfo },
  logger: { warn: mocks.loggerWarn, error: vi.fn(), info: vi.fn() }
}))

import { purgeExpiredLogs } from "@/lib/log-retention"

const auditCutoff = new Date("2024-10-16T00:00:00.000Z")
const errorCutoff = new Date("2026-07-18T00:00:00.000Z")
const audit = { id: "cleanup-1", eventType: "log_retention_cleanup" }

beforeEach(() => {
  vi.resetAllMocks()
  mocks.query.mockResolvedValue([{ locked: true, auditCutoff, errorCutoff }])
  mocks.execute.mockResolvedValueOnce(3).mockResolvedValueOnce(5)
  mocks.createAudit.mockResolvedValue(audit)
  mocks.turnstileDeleteMany.mockResolvedValue({ count: 0 })
  mocks.transaction.mockImplementation(async (run) =>
    run({
      $queryRaw: mocks.query,
      $executeRaw: mocks.execute,
      auditLog: { create: mocks.createAudit }
    })
  )
})

describe("purgeExpiredLogs", () => {
  it("uses database cutoffs, bounded batches and a transaction with an audit summary", async () => {
    expect(await purgeExpiredLogs()).toEqual({
      skipped: false,
      auditDeleted: 3,
      errorDeleted: 5,
      auditCutoff: auditCutoff.toISOString(),
      errorCutoff: errorCutoff.toISOString(),
      batchSize: 1000,
      // 第五輪 A L2：過期 Turnstile 清理筆數放進摘要。
      turnstileDeleted: 0,
      turnstileCleanupFailed: false
    })
    const lockSql = mocks.query.mock.calls[0][0].join("")
    expect(lockSql).toContain("pg_try_advisory_xact_lock")
    expect(lockSql).toContain("INTERVAL '2 years'")
    expect(lockSql).toContain("INTERVAL '90 days'")
    for (const [index, table, cutoff] of [
      [0, "audit_logs", auditCutoff],
      [1, "error_events", errorCutoff]
    ] as const) {
      const [sql, ...values] = mocks.execute.mock.calls[index]
      expect(sql.join("")).toContain(`DELETE FROM "${table}"`)
      expect(sql.join("")).toContain("FOR UPDATE SKIP LOCKED")
      expect(sql.join("")).toContain('ORDER BY "createdAt", "id"')
      expect(values).toEqual([cutoff, 1000])
    }
    expect(mocks.createAudit).toHaveBeenCalledWith({
      data: {
        eventType: "log_retention_cleanup",
        actorId: null,
        actorEmail: "system:log-retention",
        target: {
          auditDeleted: 3,
          errorDeleted: 5,
          auditCutoff: auditCutoff.toISOString(),
          errorCutoff: errorCutoff.toISOString(),
          batchSize: 1000
        },
        oldValue: undefined,
        newValue: undefined,
        reason: null,
        ipAddress: null,
        userAgent: null
      }
    })
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), {
      maxWait: 5000,
      timeout: 30000
    })
    // 過期 Turnstile 紀錄由每日排程清理（A Low-4）：驗證紀錄與 widget
    // token 認領紀錄兩個 identifier 都要清。
    expect(mocks.turnstileDeleteMany).toHaveBeenCalledWith({
      where: {
        identifier: "turnstile-verification",
        expires: { lt: expect.any(Date) }
      }
    })
    expect(mocks.turnstileDeleteMany).toHaveBeenCalledWith({
      where: {
        identifier: "turnstile-widget-token",
        expires: { lt: expect.any(Date) }
      }
    })
    expect(mocks.auditInfo).toHaveBeenCalledWith("audit", audit)
  })

  it("skips overlapping runs without deleting or creating a summary", async () => {
    mocks.query.mockResolvedValue([{ locked: false, auditCutoff, errorCutoff }])
    expect(await purgeExpiredLogs()).toMatchObject({
      skipped: true,
      auditDeleted: 0,
      errorDeleted: 0
    })
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(mocks.createAudit).not.toHaveBeenCalled()
    expect(mocks.auditInfo).not.toHaveBeenCalled()
  })

  it("does not create empty cleanup audit entries", async () => {
    mocks.execute.mockReset().mockResolvedValue(0)
    expect(await purgeExpiredLogs()).toMatchObject({
      skipped: false,
      auditDeleted: 0,
      errorDeleted: 0
    })
    expect(mocks.createAudit).not.toHaveBeenCalled()
    expect(mocks.auditInfo).not.toHaveBeenCalled()
  })

  it("propagates deletion failures so the transaction rolls back", async () => {
    mocks.execute.mockReset().mockRejectedValue(new Error("delete failed"))
    await expect(purgeExpiredLogs()).rejects.toThrow("delete failed")
    expect(mocks.createAudit).not.toHaveBeenCalled()
    expect(mocks.auditInfo).not.toHaveBeenCalled()
  })

  it("does not publish a success file entry if the transaction fails at commit", async () => {
    mocks.transaction.mockImplementation(async (run) => {
      await run({
        $queryRaw: mocks.query,
        $executeRaw: mocks.execute,
        auditLog: { create: mocks.createAudit }
      })
      throw new Error("commit failed")
    })
    await expect(purgeExpiredLogs()).rejects.toThrow("commit failed")
    expect(mocks.auditInfo).not.toHaveBeenCalled()
  })

  it("reports a failed Turnstile purge in the summary and logs a warning (A L2)", async () => {
    mocks.turnstileDeleteMany.mockRejectedValueOnce(new Error("purge failed"))

    const summary = await purgeExpiredLogs()

    expect(summary).toMatchObject({
      skipped: false,
      auditDeleted: 3,
      errorDeleted: 5,
      turnstileDeleted: 0,
      turnstileCleanupFailed: true
    })
    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      "turnstile_expired_cleanup_failed",
      expect.objectContaining({ error: expect.stringContaining("purge failed") })
    )
  })

  it("counts purged Turnstile records in the summary", async () => {
    mocks.turnstileDeleteMany
      .mockResolvedValueOnce({ count: 2 })
      .mockResolvedValueOnce({ count: 1 })

    const summary = await purgeExpiredLogs()

    expect(summary).toMatchObject({ turnstileDeleted: 3, turnstileCleanupFailed: false })
    expect(mocks.loggerWarn).not.toHaveBeenCalled()
  })
})
