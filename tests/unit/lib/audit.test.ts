import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ create: vi.fn(), auditInfo: vi.fn() }))
vi.mock("@/lib/prisma", () => ({ prisma: { auditLog: { create: mocks.create } } }))
vi.mock("@/lib/logger", () => ({ auditLogger: { info: mocks.auditInfo } }))

import { writeAuditLog } from "@/lib/audit"

beforeEach(() => vi.resetAllMocks())

describe("writeAuditLog", () => {
  it("writes the persisted record including its database identity to the audit file", async () => {
    const input = {
      eventType: "role_change" as const,
      actorEmail: "admin@example.test",
      target: {}
    }
    const record = { ...input, id: "audit-1", createdAt: new Date() }
    mocks.create.mockResolvedValue(record)
    expect(await writeAuditLog(input)).toBe(record)
    expect(mocks.auditInfo).toHaveBeenCalledWith("audit", record)
  })

  it("does not write a file entry if database persistence fails", async () => {
    mocks.create.mockRejectedValue(new Error("db down"))
    await expect(
      writeAuditLog({ eventType: "role_change", actorEmail: "admin@example.test", target: {} })
    ).rejects.toThrow("db down")
    expect(mocks.auditInfo).not.toHaveBeenCalled()
  })
})
