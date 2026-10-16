import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  transaction: vi.fn(),
  auditInfo: vi.fn(),
  auditError: vi.fn()
}))

vi.mock("@/lib/prisma", () => ({
  prisma: { auditLog: { create: mocks.create }, $transaction: mocks.transaction }
}))
vi.mock("@/lib/logger", () => ({
  auditLogger: { info: mocks.auditInfo, error: mocks.auditError }
}))

import {
  AuditWriteError,
  isRetryableAuditFailure,
  withAuditTransaction,
  writeAuditLog,
  writeAuditLogBestEffort
} from "@/lib/audit"

const input = {
  eventType: "role_change" as const,
  actorEmail: "admin@example.test",
  target: {}
}

const txClient = {
  auditLog: { create: vi.fn() },
  student: { update: vi.fn() }
}

function prismaError(code: string) {
  return Object.assign(new Error(`prisma ${code}`), { code })
}

function useTransactionClient() {
  mocks.transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
    fn(txClient)
  )
}

beforeEach(() => {
  vi.resetAllMocks()
  txClient.auditLog.create.mockReset()
  txClient.student.update.mockReset()
})

describe("isRetryableAuditFailure", () => {
  it("treats connection, timeout and conflict failures as retryable", () => {
    for (const code of ["P1001", "P1017", "P2024", "P2034", "40001", "40P01", "57P01"]) {
      expect(isRetryableAuditFailure(prismaError(code))).toBe(true)
    }
    expect(isRetryableAuditFailure(new Error("Connection terminated unexpectedly"))).toBe(true)
  })

  it("does not retry validation or integrity-policy failures", () => {
    expect(isRetryableAuditFailure(prismaError("P2002"))).toBe(false)
    expect(isRetryableAuditFailure(prismaError("23514"))).toBe(false)
    expect(isRetryableAuditFailure(new Error("Log integrity policy rejects UPDATE"))).toBe(false)
  })
})

describe("writeAuditLog", () => {
  it("writes the persisted record including its database identity to the audit file", async () => {
    const record = { ...input, id: "audit-1", createdAt: new Date() }
    mocks.create.mockResolvedValue(record)
    expect(await writeAuditLog(input)).toBe(record)
    expect(mocks.auditInfo).toHaveBeenCalledWith("audit", record)
  })

  it("does not write a file entry if database persistence fails", async () => {
    mocks.create.mockRejectedValue(new Error("db down"))
    await expect(writeAuditLog(input)).rejects.toBeInstanceOf(AuditWriteError)
    expect(mocks.auditInfo).not.toHaveBeenCalled()
  })

  it("retries transient failures and keeps the record", async () => {
    const record = { ...input, id: "audit-2", createdAt: new Date() }
    mocks.create.mockRejectedValueOnce(prismaError("P1001")).mockResolvedValueOnce(record)
    await expect(writeAuditLog(input, { baseDelayMs: 0 })).resolves.toBe(record)
    expect(mocks.create).toHaveBeenCalledTimes(2)
    expect(mocks.auditInfo).toHaveBeenCalledWith("audit", record)
  })

  it("fails closed once retries are exhausted instead of dropping the audit record", async () => {
    mocks.create.mockRejectedValue(prismaError("P1001"))
    const cause = await writeAuditLog(input, { baseDelayMs: 0, maxAttempts: 2 }).catch(
      (error: unknown) => error
    )
    expect(cause).toBeInstanceOf(AuditWriteError)
    expect((cause as AuditWriteError).attempts).toBe(2)
    expect(mocks.create).toHaveBeenCalledTimes(2)
    expect(mocks.auditInfo).not.toHaveBeenCalled()
  })

  it("does not retry non-transient failures", async () => {
    mocks.create.mockRejectedValue(prismaError("P2002"))
    await expect(writeAuditLog(input, { baseDelayMs: 0 })).rejects.toBeInstanceOf(AuditWriteError)
    expect(mocks.create).toHaveBeenCalledTimes(1)
  })
})

describe("writeAuditLogBestEffort", () => {
  it("escalates an unrecoverable failure instead of dropping post-commit events silently", async () => {
    mocks.create.mockRejectedValue(prismaError("P1001"))
    await expect(
      writeAuditLogBestEffort(input, { baseDelayMs: 0, maxAttempts: 2 })
    ).resolves.toBeNull()
    expect(mocks.create).toHaveBeenCalledTimes(2)
    expect(mocks.auditError).toHaveBeenCalledWith(
      "audit_write_lost",
      expect.objectContaining({ eventType: "role_change", attempts: 2 })
    )
    expect(mocks.auditInfo).not.toHaveBeenCalled()
  })

  it("returns the persisted record when the retry succeeds", async () => {
    const record = { ...input, id: "audit-3", createdAt: new Date() }
    mocks.create.mockRejectedValueOnce(prismaError("P1001")).mockResolvedValueOnce(record)
    await expect(writeAuditLogBestEffort(input, { baseDelayMs: 0 })).resolves.toBe(record)
    expect(mocks.auditInfo).toHaveBeenCalledWith("audit", record)
  })
})

describe("withAuditTransaction", () => {
  it("commits the business change and its audit record in one transaction", async () => {
    const record = { ...input, id: "audit-4", createdAt: new Date() }
    txClient.student.update.mockResolvedValue({ id: "student-1" })
    txClient.auditLog.create.mockResolvedValue(record)
    useTransactionClient()

    const result = await withAuditTransaction(async (tx, audit) => {
      const student = await tx.student.update({ where: { id: "student-1" }, data: {} })
      await audit({ ...input, actorId: "admin-1" })
      return student
    })

    expect(result).toEqual({ id: "student-1" })
    expect(txClient.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ eventType: "role_change", actorId: "admin-1" })
    })
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), {
      maxWait: 5000,
      timeout: 15000
    })
  })

  it("only writes the audit file entry after the transaction has committed", async () => {
    const record = { ...input, id: "audit-5", createdAt: new Date() }
    txClient.auditLog.create.mockResolvedValue(record)
    let committed = false
    mocks.auditInfo.mockImplementation(() => {
      expect(committed).toBe(true)
    })
    mocks.transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
      const result = await fn(txClient)
      committed = true
      return result
    })

    await withAuditTransaction(async (_tx, audit) => {
      await audit(input)
    })

    expect(mocks.auditInfo).toHaveBeenCalledWith("audit", record)
  })

  it("does not write a file entry when the transaction rolls back", async () => {
    txClient.auditLog.create.mockResolvedValue({ ...input, id: "audit-6", createdAt: new Date() })
    mocks.transaction.mockRejectedValue(new Error("audit rejected"))

    await expect(
      withAuditTransaction(async (_tx, audit) => {
        await audit(input)
      })
    ).rejects.toThrow("audit rejected")
    expect(mocks.auditInfo).not.toHaveBeenCalled()
  })

  it("retries a conflicting transaction because its rollback is guaranteed", async () => {
    txClient.auditLog.create.mockResolvedValue({ ...input, id: "audit-7", createdAt: new Date() })
    mocks.transaction
      .mockRejectedValueOnce(prismaError("P2034"))
      .mockImplementationOnce(async (fn: (tx: unknown) => Promise<unknown>) => fn(txClient))

    await withAuditTransaction(
      async (_tx, audit) => {
        await audit(input)
      },
      { baseDelayMs: 0 }
    )

    expect(mocks.transaction).toHaveBeenCalledTimes(2)
    expect(mocks.auditInfo).toHaveBeenCalledTimes(1)
    expect(txClient.auditLog.create).toHaveBeenCalledTimes(1)
  })

  it("propagates connection failures so the caller fails the request instead of losing the audit", async () => {
    mocks.transaction.mockRejectedValue(prismaError("P1001"))
    await expect(
      withAuditTransaction(async () => "unreachable", { baseDelayMs: 0 })
    ).rejects.toMatchObject({ code: "P1001" })
    expect(mocks.transaction).toHaveBeenCalledTimes(1)
  })
})
