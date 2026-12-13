import { afterEach, describe, expect, it, vi } from "vitest"

// actor-scope 經 api.ts 拉到 NextAuth（next/server 在 vitest 無法解析），
// 像其他路由測試一樣在模組邊界隔離。
vi.mock("@/lib/auth", () => ({ auth: vi.fn(async () => null) }))
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ origin: "http://localhost:3000" }))
}))
vi.mock("@/lib/connection-access", () => ({
  checkConnectionAccess: vi.fn(async () => ({ allowed: true, reason: null, rule: null }))
}))

// 第四輪修復（E-B2、D Low-1／Low-2／Low-5、A Low-2）的單元測試：
// actor 列鎖定、查詢參數脫敏字尾比對、非 URL 資料庫字串 fail-closed、
// 低熵檢查（重複單元 ≤16＋常見序列）。

import { assertActorScope, lockActorUserRow } from "@/lib/actor-scope"
import { databaseUrlRequiresTls, enforceDatabaseTls } from "@/lib/db-url"
import { redactFreeText } from "@/lib/logger"
import { claimQrToken, resetQrTokenPurgeThrottleForTests } from "@/lib/qr-token-use"
import { assertDatabaseCredentials, isLowEntropySecret } from "@/lib/secrets"

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("lockActorUserRow (E-B2)", () => {
  it("locks the actor row with SELECT ... FOR UPDATE and reports existence", async () => {
    const queryRaw = vi.fn(async () => [{ id: "admin-1" }])
    expect(await lockActorUserRow({ $queryRaw: queryRaw } as never, "admin-1")).toBe(true)
    const [sql, actorId] = queryRaw.mock.calls[0] as unknown as [TemplateStringsArray, string]
    expect(sql.join("")).toContain('FROM "users"')
    expect(sql.join("")).toContain("FOR UPDATE")
    expect(actorId).toBe("admin-1")

    const missing = vi.fn(async () => [])
    expect(await lockActorUserRow({ $queryRaw: missing } as never, "gone")).toBe(false)
  })

  it("assertActorScope locks the actor row before reading the role", async () => {
    const queryRaw = vi.fn(async () => [{ id: "admin-1" }])
    const findUnique = vi.fn(async () => ({
      role: "admin",
      courseAccessRestricted: false,
      permissionOverrides: [],
      courseAccess: []
    }))
    const scope = await assertActorScope(
      { $queryRaw: queryRaw, user: { findUnique } } as never,
      { id: "admin-1", email: "admin@example.test" },
      { permission: "session_close" }
    )
    expect(scope.role).toBe("admin")
    expect(queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      findUnique.mock.invocationCallOrder[0]
    )
  })

  it("assertActorScope rejects a missing actor without reading the role", async () => {
    const queryRaw = vi.fn(async () => [])
    const findUnique = vi.fn(async () => ({ role: "admin" }))
    await expect(
      assertActorScope(
        { $queryRaw: queryRaw, user: { findUnique } } as never,
        { id: "gone", email: "gone@example.test" },
        {}
      )
    ).rejects.toMatchObject({ status: 403 })
    expect(findUnique).not.toHaveBeenCalled()
  })
})

describe("redactFreeText query secrets (D Low-2 / Low-5)", () => {
  it("redacts secret parameters by suffix, not only exact names", () => {
    expect(redactFreeText("https://example.test/cb?refresh_token=abc&next=/home")).toBe(
      "https://example.test/cb?refresh_token=[redacted]&next=/home"
    )
    expect(redactFreeText("https://example.test/cb?client_secret=abc&next=/home")).toBe(
      "https://example.test/cb?client_secret=[redacted]&next=/home"
    )
    expect(redactFreeText("https://example.test/cb?code=abc123&state=xyz")).toBe(
      "https://example.test/cb?code=[redacted]&state=xyz"
    )
    expect(redactFreeText("https://example.test/cb?session=abc123&next=/home")).toBe(
      "https://example.test/cb?session=[redacted]&next=/home"
    )
    expect(redactFreeText("https://example.test/cb?access_token=abc&next=/home")).toBe(
      "https://example.test/cb?access_token=[redacted]&next=/home"
    )
  })

  it("does not redact parameters that merely contain a sensitive suffix", () => {
    expect(redactFreeText("https://example.test/cb?sessionId=abc&next=/home")).toBe(
      "https://example.test/cb?sessionId=abc&next=/home"
    )
    expect(redactFreeText("https://example.test/cb?tokenized=true&next=/home")).toBe(
      "https://example.test/cb?tokenized=true&next=/home"
    )
  })
})

describe("database URL fail-closed for non-URL strings (D Low-1)", () => {
  it("enforceDatabaseTls rejects garbage instead of silently passing it through", () => {
    expect(() => enforceDatabaseTls("not a url :::")).toThrow(/有效網址或鍵值格式/)
    // "postgresql://" 可解析但主機為空：視為遠端強制 sslmode=require，
    // 連線時仍會失敗，不會以明文放行。
    expect(enforceDatabaseTls("postgresql://")).toContain("sslmode=require")
  })

  it("enforceDatabaseTls accepts key-value format only with sslmode=require or a local host", () => {
    expect(enforceDatabaseTls("host=db.example.edu dbname=rollcall sslmode=require")).toBe(
      "host=db.example.edu dbname=rollcall sslmode=require"
    )
    expect(enforceDatabaseTls("host=localhost dbname=rollcall")).toBe(
      "host=localhost dbname=rollcall"
    )
    expect(() => enforceDatabaseTls("host=db.example.edu dbname=rollcall")).toThrow(
      /sslmode=require/
    )
  })

  it("databaseUrlRequiresTls fails closed on unparseable strings", () => {
    expect(databaseUrlRequiresTls("not a url :::")).toBe(true)
    expect(databaseUrlRequiresTls("host=db.example.edu dbname=rollcall")).toBe(true)
    expect(databaseUrlRequiresTls("host=db.example.edu dbname=rollcall sslmode=require")).toBe(
      false
    )
    expect(databaseUrlRequiresTls("host=localhost dbname=rollcall")).toBe(false)
  })

  it("assertDatabaseCredentials checks the password= field of key-value strings", () => {
    vi.stubEnv("POSTGRES_PASSWORD", "")
    vi.stubEnv(
      "DATABASE_URL",
      "host=db dbname=rollcall user=postgres password=replace-with-a-strong-db-password"
    )
    expect(() => assertDatabaseCredentials()).toThrow(/DATABASE_URL/)
    vi.stubEnv(
      "DATABASE_URL",
      "host=db dbname=rollcall user=postgres password=9f3ac21e7b6d48aa01c5e2f84b7d6a9c0"
    )
    expect(() => assertDatabaseCredentials()).not.toThrow()
    vi.stubEnv("DATABASE_URL", "not a url :::")
    expect(() => assertDatabaseCredentials()).toThrow(/有效網址或鍵值格式/)
  })
})

describe("low-entropy secrets (A Low-2)", () => {
  it("rejects repeated units up to 16 characters", () => {
    expect(isLowEntropySecret("abcdefghijklmnop".repeat(3))).toBe(true)
    expect(isLowEntropySecret("abcdefghijklmno1".repeat(3))).toBe(true)
  })

  it("rejects common numeric, alphabetic and keyboard sequences", () => {
    expect(isLowEntropySecret("1234567890".repeat(5))).toBe(true)
    expect(isLowEntropySecret("qwertyuiop".repeat(5))).toBe(true)
    expect(isLowEntropySecret("asdfghjkl;".repeat(5))).toBe(true)
    expect(isLowEntropySecret("Xy9!12345678Ab2#QwErTy9!Zx")).toBe(true)
    expect(isLowEntropySecret("0987654321".repeat(5))).toBe(true)
  })

  it("still accepts a random secret", () => {
    expect(isLowEntropySecret("k7Qw9x2ZpL4mN8vB3tR6yH1jF5dS0aG9eW2")).toBe(false)
  })
})

describe("claimQrToken purge ordering (E note)", () => {
  it("runs the hourly purge sequentially before the claim write", async () => {
    resetQrTokenPurgeThrottleForTests()
    const order: string[] = []
    const fakeClient = {
      qrTokenUse: {
        create: vi.fn(async () => {
          order.push("create")
          return {}
        }),
        findUnique: vi.fn(async () => null),
        deleteMany: vi.fn(async () => {
          order.push("purge-delete")
          return {}
        })
      },
      $queryRaw: vi.fn(async () => {
        order.push("purge-cap")
        return []
      })
    }
    expect(await claimQrToken("token-9", "s-9", "user-9", fakeClient as never)).toEqual({
      ok: true,
      duplicate: false
    })
    // 清理（過期刪除＋總量上限）必須在認領寫入之前順序完成，不可與
    // 認領寫入在同一交易客戶端並行執行。
    expect(order).toEqual(["purge-delete", "purge-cap", "create"])
  })
})
