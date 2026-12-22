import { createHash } from "node:crypto"
import { beforeEach, describe, expect, it, vi } from "vitest"

// 使用真正的 PrismaAdapter，只替換資料庫：以 Map 模擬 sessions 表的唯一鍵查詢。
const db = vi.hoisted(() => ({
  sessions: new Map<string, any>(),
  accounts: [] as any[]
}))
const prismaMock = vi.hoisted(() => ({
  session: {
    create: async ({ data }: any) => {
      db.sessions.set(data.sessionToken, { id: "session-1", ...data })
      return { ...db.sessions.get(data.sessionToken) }
    },
    findUnique: async ({ where }: any) => {
      const row = db.sessions.get(where.sessionToken)
      return row ? { ...row, user: { id: row.userId, role: "admin" } } : null
    },
    update: async ({ where, data }: any) => {
      const row = { ...db.sessions.get(where.sessionToken), ...data }
      db.sessions.delete(where.sessionToken)
      db.sessions.set(row.sessionToken, row)
      return { ...row }
    },
    delete: async ({ where }: any) => {
      const row = db.sessions.get(where.sessionToken)
      db.sessions.delete(where.sessionToken)
      return row
    }
  },
  account: {
    create: async ({ data }: any) => {
      db.accounts.push(data)
      return data
    }
  }
}))
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))

import { createAuthAdapter } from "@/lib/auth-adapter"
import { prisma } from "@/lib/prisma"

const adapter = createAuthAdapter(prisma) as Required<ReturnType<typeof createAuthAdapter>>
const cookieValue = "7f1c4a52-1d9e-4f0b-9a57-0c8f5f0f2b11"
const storedValue = createHash("sha256").update(cookieValue).digest("hex")
const session = { sessionToken: cookieValue, userId: "user-1", expires: new Date("2026-12-29") }

beforeEach(() => {
  db.sessions.clear()
  db.accounts.length = 0
})

describe("createAuthAdapter — sessions", () => {
  it("stores only the hash but returns the cookie value to Auth.js", async () => {
    const created = await adapter.createSession(session)

    expect(created.sessionToken).toBe(cookieValue)
    expect([...db.sessions.keys()]).toEqual([storedValue])
    expect(JSON.stringify([...db.sessions.values()])).not.toContain(cookieValue)
  })

  it("finds, extends and deletes the session by cookie value", async () => {
    await adapter.createSession(session)

    const found = await adapter.getSessionAndUser(cookieValue)
    expect(found?.session.sessionToken).toBe(cookieValue)
    expect(found?.user.id).toBe("user-1")

    const expires = new Date("2027-01-05")
    const updated = await adapter.updateSession({ sessionToken: cookieValue, expires })
    expect(updated?.sessionToken).toBe(cookieValue)
    expect(db.sessions.get(storedValue).expires).toEqual(expires)
    expect(db.sessions.size).toBe(1)

    // 登出稽核從 deleteSession 的回傳值取得 userId。
    expect(await adapter.deleteSession(cookieValue)).toMatchObject({ userId: "user-1" })
    expect(db.sessions.size).toBe(0)
  })

  it("rejects a stored value replayed as a cookie", async () => {
    await adapter.createSession(session)
    expect(await adapter.getSessionAndUser(storedValue)).toBeNull()
  })

  it("does not accept a plaintext row left behind by an older version", async () => {
    db.sessions.set(cookieValue, { id: "legacy", ...session })
    expect(await adapter.getSessionAndUser(cookieValue)).toBeNull()
  })
})

describe("createAuthAdapter — accounts", () => {
  it("stores the account link without any Google token", async () => {
    await adapter.linkAccount({
      userId: "user-1",
      type: "oidc",
      provider: "google",
      providerAccountId: "google-sub-1",
      access_token: "access-value",
      refresh_token: "refresh-value",
      id_token: "id-value",
      token_type: "bearer",
      scope: "openid email profile",
      expires_at: 1
    })

    expect(db.accounts).toEqual([
      { userId: "user-1", type: "oidc", provider: "google", providerAccountId: "google-sub-1" }
    ])
  })
})
