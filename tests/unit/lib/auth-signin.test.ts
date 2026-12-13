import { beforeEach, describe, expect, it, vi } from "vitest"

// 直接測試傳給 NextAuth 的 signIn callback：攔下 NextAuth 的設定物件，不啟動真正的
// Auth.js，確認 Email 驗證檢查確實接在登入流程上，而且排在任何資料庫異動之前。
const captured = vi.hoisted(() => ({ config: null as any }))
const prismaMock = vi.hoisted(() => ({
  allowedEmailDomain: { findMany: vi.fn() },
  account: { deleteMany: vi.fn() },
  user: { findUnique: vi.fn(), update: vi.fn() }
}))
const errorEventsMock = vi.hoisted(() => ({ recordErrorEvent: vi.fn(async () => undefined) }))

vi.mock("next-auth", () => ({
  default: (config: unknown) => {
    captured.config = config
    return { handlers: {}, auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn() }
  }
}))
vi.mock("next-auth/providers/google", () => ({ default: (options: unknown) => options }))
vi.mock("@auth/prisma-adapter", () => ({ PrismaAdapter: () => ({}) }))
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))
vi.mock("@/lib/audit", () => ({ writeAuditLogBestEffort: vi.fn(async () => undefined) }))
vi.mock("@/lib/error-events", () => errorEventsMock)

import "@/lib/auth"
import { hasVerifiedGoogleEmail } from "@/lib/auth-email-verified"

const googleAccount = { provider: "google", providerAccountId: "google-sub-1" }
const user = { id: "user-1", email: "student@example.test" }

function signIn(profile: Record<string, unknown> | undefined) {
  return captured.config.callbacks.signIn({ user, account: googleAccount, profile })
}

beforeEach(() => {
  vi.clearAllMocks()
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

  it("lets sign-in proceed in production once Turnstile is configured", async () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("TURNSTILE_SITE_KEY", "site-key")
    vi.stubEnv("TURNSTILE_SECRET_KEY", "secret-key")
    await expect(signIn({ email: "student@example.test", email_verified: true })).resolves.toBe(
      true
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
