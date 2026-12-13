import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    qrTokenUse: { create: vi.fn(), findUnique: vi.fn(), deleteMany: vi.fn() }
  }
}))

import { enforceDatabaseTls } from "@/lib/db-url"
import {
  cleanupRejectedFiles,
  enqueueSpooledEventWithStatus,
  isSpoolFull,
  resetEventSpoolForTests,
  spoolUsage
} from "@/lib/event-spool"
import { generateToken, verifyToken } from "@/lib/hmac"
import { maskEmail, maskIp, redactValue } from "@/lib/logger"
import { claimQrToken, purgeExpiredQrTokenUses, qrTokenFingerprint } from "@/lib/qr-token-use"
import { getPublicBaseUrl } from "@/lib/qrcode"
import { findRagicRecordByExternalKey } from "@/lib/ragic"
import { hasTrustedRequestOrigin } from "@/lib/request-security"
import { isPlaceholderSecret, validateSecret } from "@/lib/secrets"
import { getIpShareLimit } from "@/lib/system-settings"
import { verifyTurnstileToken } from "@/lib/turnstile"
import { sessionCreateSchema } from "@/lib/validation"

afterEach(() => {
  vi.unstubAllEnvs()
  resetEventSpoolForTests()
})

describe("secrets (H3)", () => {
  it("rejects .env.example placeholder values", () => {
    expect(isPlaceholderSecret("replace-with-random-secret-at-least-32-chars")).toBe(true)
    expect(isPlaceholderSecret("CHANGE_ME_BEFORE_USE___INVALID_PLACEHOLDER___")).toBe(true)
    expect(() =>
      validateSecret("QR_SECRET", "replace-with-random-hmac-secret-at-least-32-chars")
    ).toThrow(/placeholder/)
  })

  it("rejects short secrets and accepts a real random secret", () => {
    expect(() => validateSecret("QR_SECRET", "too-short")).toThrow(/at least 32 bytes/)
    expect(() => validateSecret("QR_SECRET", "")).toThrow(/required/)
    expect(validateSecret("QR_SECRET", "k7Qw9x2ZpL4mN8vB3tR6yH1jF5dS0aG9eW2")).toBe(
      "k7Qw9x2ZpL4mN8vB3tR6yH1jF5dS0aG9eW2"
    )
  })

  it("rejects low-entropy secrets (A L2)", () => {
    expect(() => validateSecret("QR_SECRET", "a".repeat(48))).toThrow(/low-entropy/)
    expect(() => validateSecret("QR_SECRET", "ab".repeat(24))).toThrow(/low-entropy/)
    expect(() => validateSecret("QR_SECRET", "abcd".repeat(12))).toThrow(/low-entropy/)
    expect(() => validateSecret("QR_SECRET", "abcdefgh".repeat(6))).toThrow(/low-entropy/)
  })
})

describe("database TLS (M7)", () => {
  it("forces sslmode=require for remote hosts", () => {
    expect(enforceDatabaseTls("postgresql://u:p@db.example.edu:5432/rollcall")).toContain(
      "sslmode=require"
    )
    expect(
      enforceDatabaseTls("postgresql://u:p@db.example.edu:5432/rollcall?sslmode=disable")
    ).toContain("sslmode=require")
  })

  it("leaves loopback connections alone", () => {
    expect(
      enforceDatabaseTls("postgresql://postgres:password@localhost:5432/rollcall")
    ).not.toContain("sslmode")
    expect(enforceDatabaseTls("postgresql://u:p@127.0.0.1:5432/rollcall")).not.toContain("sslmode")
  })
})

describe("QR token single use (H2)", () => {
  it("claims a token for the first user, allows same-user retry, rejects another user", async () => {
    const fakeClient = {
      qrTokenUse: {
        create: vi.fn(async () => ({})),
        findUnique: vi.fn(async (): Promise<{ userId: string } | null> => null)
      }
    }
    expect(await claimQrToken("token-1", "s-1", "user-1", fakeClient)).toEqual({
      ok: true,
      duplicate: false
    })
    // 唯一約束衝突 + 同一使用者 → 放行（重送）
    fakeClient.qrTokenUse.create.mockRejectedValueOnce(
      Object.assign(new Error("unique"), { code: "P2002" })
    )
    fakeClient.qrTokenUse.findUnique.mockResolvedValueOnce({ userId: "user-1" })
    expect(await claimQrToken("token-1", "s-1", "user-1", fakeClient)).toEqual({
      ok: true,
      duplicate: true
    })
    // 唯一約束衝突 + 不同使用者 → 拒絕
    fakeClient.qrTokenUse.create.mockRejectedValueOnce(
      Object.assign(new Error("unique"), { code: "P2002" })
    )
    fakeClient.qrTokenUse.findUnique.mockResolvedValueOnce({ userId: "user-2" })
    expect(await claimQrToken("token-1", "s-1", "user-1", fakeClient)).toEqual({
      ok: false,
      reason: "already_claimed_by_other_user"
    })
    expect(qrTokenFingerprint("token-1")).toBe(qrTokenFingerprint("token-1"))
    expect(qrTokenFingerprint("token-1")).not.toBe(qrTokenFingerprint("token-2"))
  })

  it("purges expired claims", async () => {
    let captured: unknown
    const deleteMany = vi.fn(async (args: unknown) => {
      captured = args
      return {}
    })
    await purgeExpiredQrTokenUses(1000, { qrTokenUse: { deleteMany } } as never)
    expect(deleteMany).toHaveBeenCalledTimes(1)
    const where = (captured as { where: { usedAt: { lt: Date } } }).where
    expect(where.usedAt.lt).toBeInstanceOf(Date)
  })

  it("enforces a total cap on the fingerprint table (A L4)", async () => {
    const deleteMany = vi.fn(async () => ({}))
    const queryRaw = vi.fn(async (..._args: unknown[]) => [])
    await purgeExpiredQrTokenUses(1000, {
      qrTokenUse: { deleteMany },
      $queryRaw: queryRaw
    } as never)
    expect(deleteMany).toHaveBeenCalledTimes(1)
    expect(queryRaw).toHaveBeenCalledTimes(1)
    const template = String(queryRaw.mock.calls[0]?.[0])
    expect(template).toContain("qr_token_uses")
    expect(template).toContain("LIMIT")
    expect(queryRaw.mock.calls[0]?.slice(1)).toContain(100_000)
  })
})

describe("HMAC caps (H2/H3)", () => {
  it("rejects a placeholder QR secret", () => {
    vi.stubEnv("QR_SECRET", "replace-with-random-hmac-secret-at-least-32-chars")
    expect(() => generateToken("session-1")).toThrow(/placeholder/)
  })

  it("clamps an over-limit validity to 60s when issuing", () => {
    vi.setSystemTime(new Date("2026-05-19T00:00:00.000Z"))
    const token = generateToken("session_1", Date.now(), 300)
    expect(Buffer.from(token, "base64url").toString("utf8")).toMatch(/^session_1:\d+:60\./)
  })

  it("rejects tokens whose payload validity or grace exceeds the caps", () => {
    vi.setSystemTime(new Date("2026-05-19T00:00:00.000Z"))
    const token = generateToken("session_1")
    expect(verifyToken(token, 600).valid).toBe(false)
    expect(verifyToken(token, 120).valid).toBe(true)
  })

  it("expires by the validity carried in the token, not the session's old setting", () => {
    vi.setSystemTime(new Date("2026-05-19T00:00:00.000Z"))
    const token = generateToken("session_1", Date.now(), 60)
    // 場次仍存舊的 300 秒設定：token 在 60 秒後仍須失效，不能跟著活 300 秒。
    vi.setSystemTime(new Date("2026-05-19T00:01:30.000Z"))
    expect(verifyToken(token, 0, Date.now(), 300).valid).toBe(false)
    vi.setSystemTime(new Date("2026-05-19T00:00:30.000Z"))
    expect(verifyToken(token, 0, Date.now(), 300).valid).toBe(true)
  })

  it("caps session creation: validity 300 / grace 600 are rejected", () => {
    const base = { officialStartTime: "2026-12-13T09:00:00+08:00" }
    expect(sessionCreateSchema.safeParse({ ...base, qrCodeValiditySeconds: 300 }).success).toBe(
      false
    )
    expect(sessionCreateSchema.safeParse({ ...base, gracePeriodSeconds: 600 }).success).toBe(false)
    expect(
      sessionCreateSchema.safeParse({ ...base, qrCodeValiditySeconds: 60, gracePeriodSeconds: 120 })
        .success
    ).toBe(true)
  })
})

describe("IP share limit default (H2)", () => {
  const fakeClient = { systemSetting: { findUnique: async () => null } } as never

  it("defaults to 3 when the env var is unset", async () => {
    delete process.env.MAX_ATTENDANCE_PER_IP_PER_SESSION
    expect(await getIpShareLimit(fakeClient)).toBe(3)
  })

  it("respects an explicit 0 (admin chose to disable) and other values", async () => {
    vi.stubEnv("MAX_ATTENDANCE_PER_IP_PER_SESSION", "0")
    expect(await getIpShareLimit(fakeClient)).toBe(0)
    vi.stubEnv("MAX_ATTENDANCE_PER_IP_PER_SESSION", "5")
    expect(await getIpShareLimit(fakeClient)).toBe(5)
  })
})

describe("request origin provenance (M3)", () => {
  it("rejects cookie-auth requests with no provenance headers when required", () => {
    expect(hasTrustedRequestOrigin(new Headers(), { requireProvenance: true })).toBe(false)
    expect(
      hasTrustedRequestOrigin(new Headers({ "sec-fetch-site": "same-origin" }), {
        requireProvenance: true
      })
    ).toBe(true)
  })

  it("keeps the legacy default for non-browser callers", () => {
    expect(hasTrustedRequestOrigin(new Headers())).toBe(true)
  })
})

describe("QR base URL in production (L1)", () => {
  it("refuses to derive the QR origin from Host when no auth URL is configured", () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("NEXTAUTH_URL", "")
    vi.stubEnv("AUTH_URL", "")
    const request = new Request("http://service-internal:3000/api/sessions/s-1/stream", {
      headers: { host: "evil.example.edu" }
    })
    expect(() => getPublicBaseUrl(request)).toThrow(/NEXTAUTH_URL/)
  })
})

describe("Turnstile in production (L10)", () => {
  it("fails closed when no keys are configured in production", async () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("TURNSTILE_SITE_KEY", "")
    vi.stubEnv("TURNSTILE_SECRET_KEY", "")
    await expect(verifyTurnstileToken(null)).resolves.toEqual({
      success: false,
      errorCodes: ["turnstile-not-configured"]
    })
  })
})

describe("log redaction (L14)", () => {
  it("masks emails, IPs and token fields", () => {
    expect(maskEmail("ming@school.edu")).toBe("m***@school.edu")
    expect(maskIp("203.0.113.42")).toBe("203.0.113.***")
    expect(
      redactValue({ userEmail: "ming@school.edu", ipAddress: "203.0.113.42", token: "abc" })
    ).toEqual({
      userEmail: "m***@school.edu",
      ipAddress: "203.0.113.***",
      token: "[redacted]"
    })
  })
})

describe("Ragic external key validation (L3)", () => {
  it("rejects commas and operators before building the where clause", async () => {
    await expect(findRagicRecordByExternalKey("a,b")).rejects.toThrow(/格式不正確/)
    await expect(findRagicRecordByExternalKey("a,eq,b")).rejects.toThrow(/格式不正確/)
    await expect(findRagicRecordByExternalKey("")).rejects.toThrow(/格式不正確/)
  })
})

describe("event spool caps (M4/L15)", () => {
  let directory: string
  const previousDirectory = process.env.EVENT_SPOOL_DIR

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "rollcall-spool-cap-test-"))
    process.env.EVENT_SPOOL_DIR = directory
  })

  afterEach(() => {
    process.env.EVENT_SPOOL_DIR = previousDirectory
    rmSync(directory, { recursive: true, force: true })
  })

  it("cleans up rejected files older than 30 days and keeps recent ones", () => {
    const oldFile = join(directory, "error-event.1.rejected.jsonl")
    const newFile = join(directory, "error-event.2.rejected.jsonl")
    writeFileSync(oldFile, "{}\n")
    writeFileSync(newFile, "{}\n")
    utimesSync(
      oldFile,
      new Date(Date.now() - 31 * 24 * 60 * 60 * 1000),
      new Date(Date.now() - 31 * 24 * 60 * 60 * 1000)
    )

    expect(cleanupRejectedFiles()).toBe(1)
    expect(readdirSync(directory)).toEqual(["error-event.2.rejected.jsonl"])
  })

  it("reports spool usage and rejects new events when the file cap is hit", () => {
    for (let i = 0; i < 500; i++) {
      writeFileSync(join(directory, `error-event.${i}.ready.jsonl`), "{}\n")
    }
    expect(spoolUsage().files).toBe(500)
    expect(isSpoolFull()).toBe(true)
    expect(
      enqueueSpooledEventWithStatus("error-event", {
        id: "evt-1",
        occurredAt: new Date().toISOString(),
        code: "AUTH_REQUIRED",
        severity: "info",
        httpStatus: 401,
        message: "x",
        path: null,
        method: null,
        courseId: null,
        sessionId: null,
        studentId: null,
        userId: null,
        userEmail: null,
        ipAddress: null,
        ipCountry: null,
        userAgent: null
      })
    ).toBe("full")
  })
})
