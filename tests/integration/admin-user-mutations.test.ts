import { beforeEach, describe, expect, it, vi } from "vitest"
import { PUT } from "@/app/api/users/[id]/role/route"
import { DELETE, GET } from "@/app/api/users/[id]/sessions/route"

const prismaMock = vi.hoisted(() => ({
  rollCallHandoff: { deleteMany: vi.fn() },
  user: { findUnique: vi.fn(), count: vi.fn(), update: vi.fn() },
  session: { deleteMany: vi.fn(), count: vi.fn() },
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

describe("DELETE /api/users/[id]/sessions", () => {
  async function revokeSessions() {
    const response = await DELETE(
      new Request("http://localhost:3000/api/users/user-2/sessions", {
        method: "DELETE"
      }),
      { params: Promise.resolve({ id: "user-2" }) }
    )
    if (!response) throw new Error("Expected a session revoke response")
    return response
  }

  function stubUsers(actorRole: string) {
    prismaMock.user.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === "admin-1"
        ? { role: actorRole }
        : { id: "user-2", email: "user2@example.test", name: "User Two", role: "user" }
    )
    prismaMock.session.deleteMany.mockResolvedValue({ count: 3 })
  }

  it("rejects a session revoke when the requester was demoted (fifth-round blocker)", async () => {
    stubUsers("student")

    const response = await revokeSessions()

    expect(response.status).toBe(403)
    expect(prismaMock.session.deleteMany).not.toHaveBeenCalled()
    expect(prismaMock.auditLog.create).not.toHaveBeenCalled()
  })

  it("revokes all sessions and audits in the same transaction when still admin", async () => {
    stubUsers("admin")

    const response = await revokeSessions()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      message: "已撤銷該使用者的全部 Session",
      revokedSessions: 3
    })
    expect(prismaMock.session.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-2" }
    })
    expect(prismaMock.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ eventType: "session_revoke", actorId: "admin-1" })
    })
  })

  it("locks the actor row with FOR UPDATE before re-checking the role (E-B2)", async () => {
    stubUsers("admin")

    const response = await revokeSessions()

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

describe("GET /api/users/[id]/sessions", () => {
  async function countSessions() {
    const response = await GET(new Request("http://localhost:3000/api/users/user-2/sessions"), {
      params: Promise.resolve({ id: "user-2" })
    })
    if (!response) throw new Error("Expected a session count response")
    return response
  }

  it("rejects the count when the requester was demoted", async () => {
    prismaMock.user.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === "admin-1" ? { role: "student" } : { id: "user-2", email: "user2@example.test" }
    )
    prismaMock.session.count.mockResolvedValue(2)

    const response = await countSessions()

    expect(response.status).toBe(403)
    expect(prismaMock.session.count).not.toHaveBeenCalled()
  })

  it("counts only unexpired sessions when still admin", async () => {
    prismaMock.user.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === "admin-1" ? { role: "admin" } : { id: "user-2", email: "user2@example.test" }
    )
    prismaMock.session.count.mockResolvedValue(2)

    const response = await countSessions()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      userId: "user-2",
      userEmail: "user2@example.test",
      activeSessions: 2
    })
    expect(prismaMock.session.count).toHaveBeenCalledWith({
      where: { userId: "user-2", expires: { gt: expect.any(Date) } }
    })
  })
})
