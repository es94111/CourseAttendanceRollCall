import { readFileSync } from "node:fs"
import { describe, expect, it, vi } from "vitest"
import { generateToken, verifyToken } from "@/lib/hmac"
import { claimQrToken, resetQrTokenPurgeThrottleForTests } from "@/lib/qr-token-use"
import { sessionCreateSchema } from "@/lib/validation"

const SESSION_BASE = {
  officialStartTime: new Date("2026-12-13T09:00:00.000Z").toISOString(),
  autoExpireMinutes: 90,
  qrCodeValiditySeconds: 15
}

describe("grace period default 5 seconds (v0.14.1)", () => {
  it("defaults gracePeriodSeconds to 5 when omitted", () => {
    const parsed = sessionCreateSchema.safeParse(SESSION_BASE)
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data.gracePeriodSeconds).toBe(5)
      // 有效秒數預設不動
      expect(parsed.data.qrCodeValiditySeconds).toBe(15)
    }
  })

  it("respects an admin-specified grace period and enforces the 120s cap", () => {
    const specified = sessionCreateSchema.safeParse({ ...SESSION_BASE, gracePeriodSeconds: 30 })
    expect(specified.success).toBe(true)
    if (specified.success) expect(specified.data.gracePeriodSeconds).toBe(30)

    expect(
      sessionCreateSchema.safeParse({ ...SESSION_BASE, gracePeriodSeconds: 120 }).success
    ).toBe(true)
    expect(
      sessionCreateSchema.safeParse({ ...SESSION_BASE, gracePeriodSeconds: 121 }).success
    ).toBe(false)
    expect(sessionCreateSchema.safeParse({ ...SESSION_BASE, gracePeriodSeconds: 0 }).success).toBe(
      false
    )
  })

  it("verifies a token with the new default grace: valid at +19s, expired at +21s", () => {
    // 有效 15 秒＋寬限 5 秒＝實際可用 20 秒。
    const issuedAt = Date.now()
    const token = generateToken("session-1", issuedAt, 15)
    expect(verifyToken(token, 5, issuedAt + 19_000, 15).valid).toBe(true)
    expect(verifyToken(token, 5, issuedAt + 21_000, 15).valid).toBe(false)
    // 管理員指定 30 秒時以指定值為準：+44 秒仍有效。
    expect(verifyToken(token, 30, issuedAt + 44_000, 15).valid).toBe(true)
  })

  it("migration alters attendance_sessions, not the Auth.js sessions table", () => {
    const sql = readFileSync(
      "prisma/migrations/20261213010000_grace_period_default_5/migration.sql",
      "utf8"
    )
    expect(sql).toContain(
      'ALTER TABLE "attendance_sessions" ALTER COLUMN "gracePeriodSeconds" SET DEFAULT 5;'
    )
    expect(sql).not.toMatch(/ALTER TABLE "sessions"/)
  })
})

describe("QR token claim is per-user (v0.14.1)", () => {
  it("lets 50 different accounts claim the same token, and flags same-account resend as duplicate", async () => {
    resetQrTokenPurgeThrottleForTests()
    const claimed = new Set<string>()
    const fakeClient = {
      qrTokenUse: {
        create: vi.fn(async ({ data }: { data: { tokenHash: string; userId: string } }) => {
          const key = `${data.tokenHash}:${data.userId}`
          if (claimed.has(key)) {
            throw Object.assign(new Error("unique"), { code: "P2002" })
          }
          claimed.add(key)
          return {}
        }),
        deleteMany: vi.fn(async () => ({}))
      },
      $queryRaw: vi.fn(async () => [])
    }
    for (let i = 0; i < 50; i++) {
      expect(await claimQrToken("token-50", "s-1", `user-${i}`, fakeClient as never)).toEqual({
        ok: true,
        duplicate: false
      })
    }
    expect(await claimQrToken("token-50", "s-1", "user-0", fakeClient as never)).toEqual({
      ok: true,
      duplicate: true
    })
    // 同一帳號用另一串 token 仍可認領（主鍵含 tokenHash）
    expect(await claimQrToken("token-51", "s-1", "user-0", fakeClient as never)).toEqual({
      ok: true,
      duplicate: false
    })
  })
})
