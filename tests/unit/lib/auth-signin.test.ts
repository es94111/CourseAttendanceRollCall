import { beforeEach, describe, expect, it, vi } from "vitest"

// 直接測試傳給 NextAuth 的 signIn callback：攔下 NextAuth 的設定物件，不啟動真正的
// Auth.js，確認 Email 驗證檢查確實接在登入流程上，而且排在任何資料庫異動之前。
const captured = vi.hoisted(() => ({ config: null as any }))
const prismaMock = vi.hoisted(() => ({
  allowedEmailDomain: { findMany: vi.fn() },
  account: { deleteMany: vi.fn() },
  user: { findUnique: vi.fn(), update: vi.fn() },
  verificationToken: { create: vi.fn(async () => ({})), deleteMany: vi.fn() }
}))
const errorEventsMock = vi.hoisted(() => ({ recordErrorEvent: vi.fn(async () => undefined) }))
const cookiesMock = vi.hoisted(() => ({ get: vi.fn() }))

vi.mock("next-auth", () => ({
  default: (config: unknown) => {
    captured.config = config
    return { handlers: {}, auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn() }
  }
}))
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => cookiesMock),
  headers: vi.fn(async () => new Headers())
}))
vi.mock("next-auth/providers/google", () => ({ default: (options: unknown) => options }))
const baseAdapterMock = vi.hoisted(() => ({ getSessionAndUser: vi.fn(async () => null) }))
vi.mock("@auth/prisma-adapter", () => ({ PrismaAdapter: () => baseAdapterMock }))
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))
vi.mock("@/lib/audit", () => ({ writeAuditLogBestEffort: vi.fn(async () => undefined) }))
vi.mock("@/lib/error-events", () => errorEventsMock)

import "@/lib/auth"
import { hasVerifiedGoogleEmail } from "@/lib/auth-email-verified"
import { hashSessionToken } from "@/lib/auth-session"
import { buildTurnstileVerificationProof } from "@/lib/turnstile-verification"

const googleAccount = { provider: "google", providerAccountId: "google-sub-1" }
const user = { id: "user-1", email: "student@example.test" }

function signIn(profile: Record<string, unknown> | undefined) {
  return captured.config.callbacks.signIn({ user, account: googleAccount, profile })
}

// 以有效的單次驗證紀錄登入：cookie 帶簽名 proof，DB deleteMany 回傳
// count 1（原子作廢成功）。
function withValidTurnstileProof() {
  const proof = buildTurnstileVerificationProof("proof-nonce", Date.now() + 60_000)
  cookiesMock.get.mockImplementation((name: string) =>
    name === "turnstile-verified" ? { value: proof } : undefined
  )
  prismaMock.verificationToken.deleteMany.mockResolvedValue({ count: 1 })
}

function withoutTurnstileProof() {
  cookiesMock.get.mockImplementation(() => undefined)
  prismaMock.verificationToken.deleteMany.mockResolvedValue({ count: 0 })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.unstubAllEnvs()
  withoutTurnstileProof()
  prismaMock.allowedEmailDomain.findMany.mockResolvedValue([])
  prismaMock.user.findUnique.mockResolvedValue({ id: "user-1", role: "student" })
})

describe("hasVerifiedGoogleEmail", () => {
  it("accepts only the boolean true", () => {
    expect(hasVerifiedGoogleEmail({ email_verified: true })).toBe(true)
    expect(hasVerifiedGoogleEmail({ email_verified: false })).toBe(false)
    expect(hasVerifiedGoogleEmail({ email_verified: "true" })).toBe(false)
    expect(hasVerifiedGoogleEmail({ email_verified: 1 })).toBe(false)
    expect(hasVerifiedGoogleEmail({})).toBe(false)
    expect(hasVerifiedGoogleEmail(null)).toBe(false)
    expect(hasVerifiedGoogleEmail(undefined)).toBe(false)
  })
})

describe("signIn callback", () => {
  it("lets a Google account with a verified email sign in", async () => {
    await expect(signIn({ email: "student@example.test", email_verified: true })).resolves.toBe(
      true
    )
    expect(errorEventsMock.recordErrorEvent).not.toHaveBeenCalled()
  })

  it("refuses every sign-in in production when Turnstile is not configured (A-2)", async () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("TURNSTILE_SITE_KEY", "")
    vi.stubEnv("TURNSTILE_SECRET_KEY", "")
    await expect(signIn({ email: "student@example.test", email_verified: true })).resolves.toBe(
      "/login?error=turnstile-not-configured"
    )
    expect(errorEventsMock.recordErrorEvent).toHaveBeenCalledWith(
      expect.objectContaining({ code: "TURNSTILE_FAILED", userEmail: "student@example.test" })
    )
    // 未設 Turnstile 時不可走到帳號對應、角色調整等後續流程。
    expect(prismaMock.allowedEmailDomain.findMany).not.toHaveBeenCalled()
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled()
  })

  it("lets sign-in proceed in production once Turnstile is configured and verified (A-B1)", async () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("TURNSTILE_SITE_KEY", "site-key")
    vi.stubEnv("TURNSTILE_SECRET_KEY", "secret-key")
    withValidTurnstileProof()
    await expect(signIn({ email: "student@example.test", email_verified: true })).resolves.toBe(
      true
    )
    // 單次驗證紀錄在登入時被原子作廢。
    expect(prismaMock.verificationToken.deleteMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ identifier: "turnstile-verification" })
      })
    )
  })

  it("refuses sign-in in production when Turnstile is configured but there is no verification record (A-B1)", async () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("TURNSTILE_SITE_KEY", "site-key")
    vi.stubEnv("TURNSTILE_SECRET_KEY", "secret-key")
    withoutTurnstileProof()
    await expect(signIn({ email: "student@example.test", email_verified: true })).resolves.toBe(
      "/login?error=turnstile-failed"
    )
    expect(errorEventsMock.recordErrorEvent).toHaveBeenCalledWith(
      expect.objectContaining({ code: "TURNSTILE_FAILED", userEmail: "student@example.test" })
    )
    expect(prismaMock.allowedEmailDomain.findMany).not.toHaveBeenCalled()
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled()
  })

  it("refuses sign-in when the verification record was already consumed (A-B1 single-use)", async () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("TURNSTILE_SITE_KEY", "site-key")
    vi.stubEnv("TURNSTILE_SECRET_KEY", "secret-key")
    const proof = buildTurnstileVerificationProof("used-nonce", Date.now() + 60_000)
    cookiesMock.get.mockImplementation((name: string) =>
      name === "turnstile-verified" ? { value: proof } : undefined
    )
    // 第一次作廢成功、第二次紀錄已不在。
    prismaMock.verificationToken.deleteMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 })
    await expect(signIn({ email: "student@example.test", email_verified: true })).resolves.toBe(
      true
    )
    await expect(signIn({ email: "student@example.test", email_verified: true })).resolves.toBe(
      "/login?error=turnstile-failed"
    )
  })

  it.each([
    ["false", { email: "student@example.test", email_verified: false }],
    ["missing", { email: "student@example.test" }],
    ["a string", { email: "student@example.test", email_verified: "true" }],
    ["no profile", undefined]
  ])("rejects a Google sign-in whose email_verified is %s", async (_label, profile) => {
    // 導回登入頁並帶上原因，而不是 Auth.js 內建的英文錯誤頁。
    await expect(signIn(profile)).resolves.toBe("/login?error=email-unverified")
    expect(errorEventsMock.recordErrorEvent).toHaveBeenCalledWith(
      expect.objectContaining({ code: "FORBIDDEN", userEmail: "student@example.test" })
    )
    // 未驗證的 Email 不可走到帳號對應、角色調整等後續流程。
    expect(prismaMock.allowedEmailDomain.findMany).not.toHaveBeenCalled()
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled()
    expect(prismaMock.user.update).not.toHaveBeenCalled()
    expect(prismaMock.account.deleteMany).not.toHaveBeenCalled()
  })

  it("checks the email before the account-mismatch cleanup", async () => {
    // Email 與帳號不一致時系統會刪除既有的帳號連結；未驗證的登入不可觸發這個動作，
    // 驗證檢查必須排在它前面。
    await expect(signIn({ email: "other@example.test", email_verified: false })).resolves.toBe(
      "/login?error=email-unverified"
    )
    expect(prismaMock.account.deleteMany).not.toHaveBeenCalled()

    // 已驗證但 Email 不一致時，才走原本的清除流程。
    await expect(signIn({ email: "other@example.test", email_verified: true })).resolves.toBe(
      "/login?error=account-mismatch"
    )
    expect(prismaMock.account.deleteMany).toHaveBeenCalledTimes(1)
  })
})

describe("signOut event", () => {
  function signOutEvent() {
    return captured.config.events.signOut({ session: { userId: "user-1" } })
  }

  it("revokes an unused Turnstile verification on native sign-out (C Low-1)", async () => {
    // 原生登出（Auth.js /api/auth/signout）之前不會作廢未用的單次驗證紀錄，
    // 同一瀏覽器的下一位使用者仍可用它登入；signOut 事件必須順手作廢。
    withValidTurnstileProof()
    await signOutEvent()
    expect(prismaMock.verificationToken.deleteMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ identifier: "turnstile-verification" })
      })
    )
  })

  it("still completes sign-out when there is no verification record", async () => {
    withoutTurnstileProof()
    await expect(signOutEvent()).resolves.toBeUndefined()
    // 沒有 cookie 可作廢時，不應把登出本身擋下。
    expect(prismaMock.verificationToken.deleteMany).not.toHaveBeenCalled()
  })
})

describe("database adapter", () => {
  it("looks sessions up by hash, not by the cookie value", async () => {
    await captured.config.adapter.getSessionAndUser("cookie-value")
    expect(baseAdapterMock.getSessionAndUser).toHaveBeenCalledWith(hashSessionToken("cookie-value"))
  })
})

describe("session callback", () => {
  it("exposes only the listed fields, never the session token", async () => {
    const expires = new Date("2026-12-29T00:00:00Z")
    const dbUser = {
      id: "user-1",
      role: "admin",
      name: "Admin",
      email: "admin@example.test",
      image: null,
      emailVerified: null,
      courseAccessRestricted: false
    }
    // Auth.js 的 database 策略會把整筆 session 資料列與 user 一起傳進來。
    const result = await captured.config.callbacks.session({
      session: { id: "s-1", sessionToken: "cookie-value", userId: "user-1", expires, user: dbUser },
      user: dbUser
    })

    expect(result).toEqual({
      expires,
      user: {
        id: "user-1",
        role: "admin",
        name: "Admin",
        email: "admin@example.test",
        image: null
      }
    })
  })
})
