import { beforeEach, describe, expect, it, vi } from "vitest"
import { PUT } from "@/app/api/users/[id]/role/route"

const prismaMock = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), count: vi.fn(), update: vi.fn() },
  auditLog: { create: vi.fn() },
  errorEvent: { create: vi.fn() },
  // 交易內重查操作者列時先以 FOR UPDATE 鎖列（E-B2）：假交易也要提供
  // $queryRaw，回傳一列表示使用者存在。
  $queryRaw: vi.fn(async () => [{ id: "admin-1" }]),
  $transaction: vi.fn()
}))

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))
vi.mock("@/lib/auth", () => ({
  auth: vi.fn(async () => ({
    user: { id: "admin-1", email: "admin@example.test", role: "admin" }
  }))
}))
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ origin: "http://localhost:3000" }))
}))
vi.mock("@/lib/connection-access", () => ({
  checkConnectionAccess: vi.fn(async () => ({ allowed: true }))
}))
vi.mock("@/lib/logger", () => ({
  auditLogger: { info: vi.fn() },
  logger: { error: vi.fn() }
}))

beforeEach(() => {
  vi.resetAllMocks()
  prismaMock.$queryRaw.mockImplementation(async () => [{ id: "admin-1" }])
  prismaMock.$transaction.mockImplementation((run: (tx: typeof prismaMock) => unknown) =>
    run(prismaMock)
  )
  prismaMock.user.count.mockResolvedValue(2)
})

async function changeRole() {
  const response = await PUT(
    new Request("http://localhost:3000/api/users/admin-2/role", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "student" })
    }),
    { params: Promise.resolve({ id: "admin-2" }) }
  )
  if (!response) throw new Error("Expected a role change response")
  return response
}

describe("PUT /api/users/[id]/role", () => {
  it("rejects a role change when the requester no longer has administrator authority", async () => {
    prismaMock.user.findUnique.mockImplementation(async ({ where }) => ({
      role: where.id === "admin-1" ? "student" : "admin"
    }))

    const response = await changeRole()

    expect(response.status).toBe(403)
    expect(prismaMock.user.update).not.toHaveBeenCalled()
    expect(prismaMock.auditLog.create).not.toHaveBeenCalled()
  })

  it("keeps an authorized role change and its audit record in the transaction", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ role: "admin" })

    const response = await changeRole()

    expect(response.status).toBe(200)
    expect(prismaMock.user.update).toHaveBeenCalledWith({
      where: { id: "admin-2" },
      data: { role: "student" }
    })
    expect(prismaMock.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ eventType: "role_change", actorId: "admin-1" })
    })
  })

  it("locks the actor row with FOR UPDATE before re-checking the role (E-B2)", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ role: "admin" })

    const response = await changeRole()

    expect(response.status).toBe(200)
    expect(prismaMock.$queryRaw).toHaveBeenCalled()
    const [sql, actorId] = prismaMock.$queryRaw.mock.calls[0] as unknown as [
      TemplateStringsArray,
      string
    ]
    expect(sql.join("")).toContain('FROM "users"')
    expect(sql.join("")).toContain("FOR UPDATE")
    expect(actorId).toBe("admin-1")
  })
})
