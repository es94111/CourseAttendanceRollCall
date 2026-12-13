import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// 第二輪 Code Review 阻擋項的回歸測試（v0.14.0 round 2）。
// 只測純函式與以 mock 隔離的路由，不碰資料庫。

vi.mock("@/lib/error-events", () => ({ recordErrorEvent: vi.fn(async () => undefined) }))
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ origin: "http://localhost:3000" }))
}))
// secure-signout 與 log-retention 路由測試用的 mock：頂層宣告，
// 動態 import 路由時才會套用（vi.doMock 不可在 describe 內使用）。
const routeMocks = vi.hoisted(() => ({
  signOut: vi.fn(async () => undefined),
  purgeExpiredLogs: vi.fn(async () => ({ skipped: false }))
}))
vi.mock("@/lib/auth", () => ({ signOut: routeMocks.signOut }))
vi.mock("@/lib/log-retention", () => ({
  purgeExpiredLogs: routeMocks.purgeExpiredLogs
}))

import { enforceDatabaseTls, isInternalDatabaseHost } from "@/lib/db-url"
import { redactFreeText, redactValue } from "@/lib/logger"
import { hasTrustedRequestOrigin } from "@/lib/request-security"
import {
  assertStartupSecrets,
  isNextBuildProcess,
  isPlaceholderSecret,
  tryValidateSecret,
  validateSecret
} from "@/lib/secrets"
import { isTurnstileRequired } from "@/lib/turnstile"

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("database TLS internal hosts (D-1 / M7)", () => {
  it.each([
    ["localhost", "postgresql://u:p@localhost:5432/rollcall"],
    ["127.0.0.1", "postgresql://u:p@127.0.0.1:5432/rollcall"],
    ["::1", "postgresql://u:p@[::1]:5432/rollcall"],
    ["compose service name", "postgresql://u:p@db:5432/rollcall"],
    ["another container name", "postgresql://u:p@postgres-1:5432/rollcall"],
    ["10/8 private", "postgresql://u:p@10.0.0.5:5432/rollcall"],
    ["172.16/12 private", "postgresql://u:p@172.16.0.2:5432/rollcall"],
    ["172.31 private", "postgresql://u:p@172.31.255.1:5432/rollcall"],
    ["192.168/16 private", "postgresql://u:p@192.168.1.10:5432/rollcall"],
    ["169.254 link-local", "postgresql://u:p@169.254.10.20:5432/rollcall"],
    ["ULA IPv6", "postgresql://u:p@[fd00::1]:5432/rollcall"],
    ["link-local IPv6", "postgresql://u:p@[fe80::1]:5432/rollcall"],
    [".internal domain", "postgresql://u:p@app.internal:5432/rollcall"],
    [".local domain", "postgresql://u:p@db.local:5432/rollcall"],
    ["cluster.local", "postgresql://u:p@db.svc.cluster.local:5432/rollcall"]
  ])("leaves %s alone: %s", (_label, url) => {
    expect(enforceDatabaseTls(url)).not.toContain("sslmode")
  })

  it.each([
    ["public IPv4", "postgresql://u:p@8.8.8.8:5432/rollcall"],
    ["172.15 is public, not 172.16/12", "postgresql://u:p@172.15.0.2:5432/rollcall"],
    ["172.32 is public, not 172.16/12", "postgresql://u:p@172.32.0.2:5432/rollcall"],
    ["public DNS name", "postgresql://u:p@db.example.edu:5432/rollcall"],
    ["dotted container-ish name", "postgresql://u:p@db.example.internal.evil.test:5432/rollcall"],
    ["hex public IP 0x08080808", "postgresql://u:p@0x08080808:5432/rollcall"],
    ["decimal public IP 134744072", "postgresql://u:p@134744072:5432/rollcall"],
    ["pure numeric host 12345 (0.0.48.57, public)", "postgresql://u:p@12345:5432/rollcall"]
  ])("forces sslmode=require for %s", (_label, url) => {
    expect(enforceDatabaseTls(url)).toContain("sslmode=require")
  })

  it.each([
    ["hex loopback 0x7f000001", "postgresql://u:p@0x7f000001:5432/rollcall"],
    ["decimal loopback 2130706433", "postgresql://u:p@2130706433:5432/rollcall"],
    ["octal loopback 017700000001", "postgresql://u:p@017700000001:5432/rollcall"],
    ["decimal private 3232235521 (192.168.0.1)", "postgresql://u:p@3232235521:5432/rollcall"],
    ["dotted hex loopback 0x7f.0.0.1", "postgresql://u:p@0x7f.0.0.1:5432/rollcall"]
  ])("leaves numeric-form internal IPs alone (D #3): %s", (_label, url) => {
    expect(enforceDatabaseTls(url)).not.toContain("sslmode")
  })

  it("isInternalDatabaseHost distinguishes the boundary cases", () => {
    expect(isInternalDatabaseHost("db")).toBe(true)
    expect(isInternalDatabaseHost("172.16.0.1")).toBe(true)
    expect(isInternalDatabaseHost("172.32.0.1")).toBe(false)
    expect(isInternalDatabaseHost("example.edu")).toBe(false)
    expect(isInternalDatabaseHost("")).toBe(false)
  })
})

describe("startup secrets (D H3)", () => {
  it("detects next build from argv, not from NEXT_PHASE", () => {
    expect(isNextBuildProcess(["node", "/app/node_modules/.bin/next", "build"])).toBe(true)
    expect(isNextBuildProcess(["node", "/app/node_modules/.bin/next", "start"])).toBe(false)
    expect(isNextBuildProcess(["node", "/app/server.js"])).toBe(false)
    expect(isNextBuildProcess(["node", "/app/node_modules/.bin/next", "dev"])).toBe(false)
  })

  it("validates NEXTAUTH_SECRET and QR_SECRET at startup", () => {
    vi.stubEnv("NEXTAUTH_SECRET", "k7Qw9x2ZpL4mN8vB3tR6yH1jF5dS0aG9eW2")
    vi.stubEnv("QR_SECRET", "m3Xv8qZtY6wK2pL9nB4rT7hJ1dF5sA0cE8gU")
    expect(() => assertStartupSecrets()).not.toThrow()
  })

  it("refuses a placeholder QR secret at startup", () => {
    vi.stubEnv("NEXTAUTH_SECRET", "k7Qw9x2ZpL4mN8vB3tR6yH1jF5dS0aG9eW2")
    vi.stubEnv("QR_SECRET", "replace-with-random-hmac-secret-at-least-32-chars")
    expect(() => assertStartupSecrets()).toThrow(/placeholder/)
  })

  it("refuses a missing NEXTAUTH_SECRET at startup", () => {
    vi.stubEnv("NEXTAUTH_SECRET", "")
    vi.stubEnv("QR_SECRET", "m3Xv8qZtY6wK2pL9nB4rT7hJ1dF5sA0cE8gU")
    expect(() => assertStartupSecrets()).toThrow(/required/)
  })

  it("refuses a placeholder or literal-password database credential at startup (D #2)", () => {
    vi.stubEnv("NEXTAUTH_SECRET", "k7Qw9x2ZpL4mN8vB3tR6yH1jF5dS0aG9eW2")
    vi.stubEnv("QR_SECRET", "m3Xv8qZtY6wK2pL9nB4rT7hJ1dF5sA0cE8gU")
    vi.stubEnv("POSTGRES_PASSWORD", "password")
    expect(() => assertStartupSecrets()).toThrow(/POSTGRES_PASSWORD/)
    vi.stubEnv("POSTGRES_PASSWORD", "replace-with-a-strong-db-password")
    expect(() => assertStartupSecrets()).toThrow(/POSTGRES_PASSWORD/)
    vi.stubEnv("POSTGRES_PASSWORD", "9f3ac21e7b6d48aa01c5e2f84b7d6a9c0")
    vi.stubEnv(
      "DATABASE_URL",
      "postgresql://postgres:replace-with-a-strong-db-password@db:5432/rollcall"
    )
    expect(() => assertStartupSecrets()).toThrow(/DATABASE_URL/)
    vi.stubEnv(
      "DATABASE_URL",
      "postgresql://postgres:9f3ac21e7b6d48aa01c5e2f84b7d6a9c0@db:5432/rollcall"
    )
    expect(() => assertStartupSecrets()).not.toThrow()
  })

  it("skips validation during next build, even with placeholder secrets", () => {
    const originalArgv = process.argv
    process.argv = ["node", "/app/node_modules/.bin/next", "build"]
    try {
      vi.stubEnv("NEXTAUTH_SECRET", "replace-with-random-secret-at-least-32-chars")
      vi.stubEnv("QR_SECRET", "replace-with-random-hmac-secret-at-least-32-chars")
      expect(() => assertStartupSecrets()).not.toThrow()
    } finally {
      process.argv = originalArgv
    }
  })

  it("tryValidateSecret returns null for placeholder worker tokens", () => {
    expect(
      tryValidateSecret("RAGIC_WORKER_TOKEN", "replace-with-random-ragic-worker-token")
    ).toBeNull()
    expect(
      tryValidateSecret("LOG_RETENTION_TOKEN", "replace-with-random-log-retention-token")
    ).toBeNull()
    expect(tryValidateSecret("RAGIC_WORKER_TOKEN", "a".repeat(48))).toBeNull()
    expect(tryValidateSecret("RAGIC_WORKER_TOKEN", "ab".repeat(24))).toBeNull()
    expect(tryValidateSecret("RAGIC_WORKER_TOKEN", "k7Qw9x2ZpL4mN8vB3tR6yH1jF5dS0aG9eW2")).toBe(
      "k7Qw9x2ZpL4mN8vB3tR6yH1jF5dS0aG9eW2"
    )
    expect(tryValidateSecret("RAGIC_WORKER_TOKEN", "short")).toBeNull()
    expect(isPlaceholderSecret("replace-with-random-ragic-worker-token")).toBe(true)
    expect(() => validateSecret("QR_SECRET", "a".repeat(48))).toThrow(/low-entropy/)
  })
})

describe("Turnstile required check (A-2)", () => {
  it("is fail-closed when only one key is configured in production", () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("TURNSTILE_SITE_KEY", "site-key")
    vi.stubEnv("TURNSTILE_SECRET_KEY", "")
    expect(isTurnstileRequired()).toBe(true)
  })

  it("is not required when both keys are configured in production", () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("TURNSTILE_SITE_KEY", "site-key")
    vi.stubEnv("TURNSTILE_SECRET_KEY", "secret-key")
    expect(isTurnstileRequired()).toBe(false)
  })

  it("is not required outside production", () => {
    vi.stubEnv("NODE_ENV", "test")
    vi.stubEnv("TURNSTILE_SITE_KEY", "")
    vi.stubEnv("TURNSTILE_SECRET_KEY", "")
    expect(isTurnstileRequired()).toBe(false)
  })
})

describe("request origin by method (C F2)", () => {
  it("rejects a state-changing request that only has Sec-Fetch-Site", () => {
    const headers = new Headers({ "sec-fetch-site": "same-origin" })
    expect(hasTrustedRequestOrigin(headers, { requireProvenance: true, method: "POST" })).toBe(
      false
    )
    expect(hasTrustedRequestOrigin(headers, { requireProvenance: true, method: "DELETE" })).toBe(
      false
    )
  })

  it("accepts a state-changing request with a trusted Origin", () => {
    vi.stubEnv("NEXTAUTH_URL", "https://attendance.example.edu")
    const headers = new Headers({
      origin: "https://attendance.example.edu",
      "sec-fetch-site": "same-origin"
    })
    expect(hasTrustedRequestOrigin(headers, { requireProvenance: true, method: "POST" })).toBe(true)
  })

  it("still allows navigation-style GET with Sec-Fetch-Site: none", () => {
    const headers = new Headers({ "sec-fetch-site": "none" })
    expect(hasTrustedRequestOrigin(headers, { requireProvenance: true, method: "GET" })).toBe(true)
    expect(hasTrustedRequestOrigin(headers, { requireProvenance: true })).toBe(true)
  })

  it("rejects a state-changing request with Sec-Fetch-Site: none and no Origin", () => {
    const headers = new Headers({ "sec-fetch-site": "none" })
    expect(hasTrustedRequestOrigin(headers, { requireProvenance: true, method: "POST" })).toBe(
      false
    )
  })

  it("rejects cross-site Fetch Metadata for any method", () => {
    const headers = new Headers({ "sec-fetch-site": "cross-site" })
    expect(hasTrustedRequestOrigin(headers, { requireProvenance: true, method: "GET" })).toBe(false)
  })
})

describe("log redaction (D L14)", () => {
  it("masks every IP key spelling, not just ip/ipAddress", () => {
    expect(
      redactValue({
        ip_address: "203.0.113.42",
        clientIp: "203.0.113.43",
        client_ip: "203.0.113.44",
        sourceIp: "203.0.113.45",
        ip: "203.0.113.46",
        ipCountry: "TW",
        ipCountryName: "Taiwan"
      })
    ).toEqual({
      ip_address: "203.0.113.***",
      clientIp: "203.0.113.***",
      client_ip: "203.0.113.***",
      sourceIp: "203.0.113.***",
      ip: "203.0.113.***",
      ipCountry: "TW",
      ipCountryName: "Taiwan"
    })
  })

  it("redacts Bearer tokens in error objects and free-text line fields", () => {
    const redacted = redactValue({
      error: new Error("request failed with Authorization: Bearer abc123-secret-token"),
      line: '{"userEmail":"ming@school.edu","ipAddress":"203.0.113.42","token":"Bearer xyz"}'
    }) as { error: { message: string }; line: string }
    expect(redacted.error.message).not.toContain("abc123-secret-token")
    expect(redacted.error.message).toContain("Bearer [redacted]")
    expect(redacted.line).not.toContain("ming@school.edu")
    expect(redacted.line).not.toContain("203.0.113.42")
    expect(redacted.line).not.toContain("Bearer xyz")
    expect(redacted.line).toContain("m***@school.edu")
  })

  it("does not mask keys that merely contain the substring ip (D #4)", () => {
    expect(
      redactValue({
        description: "session description text",
        recipient: "ming@school.edu",
        principal: "teacher-1"
      })
    ).toEqual({
      description: "session description text",
      recipient: "m***@school.edu",
      principal: "teacher-1"
    })
  })

  it("redacts Basic auth, query-string secrets, credential and standalone session keys (D #5)", () => {
    expect(redactFreeText("Authorization: Basic dXNlcjpwYXNzd29yZA==")).toBe(
      "Authorization: Basic [redacted]"
    )
    expect(redactFreeText("callback failed: https://example.test/cb?token=abc123&next=/home")).toBe(
      "callback failed: https://example.test/cb?token=[redacted]&next=/home"
    )
    expect(redactFreeText("callback failed: https://example.test/cb?sessionToken=abc123")).toBe(
      "callback failed: https://example.test/cb?sessionToken=[redacted]"
    )
    expect(redactValue({ credential: "secret-value", session: "session-token-value" })).toEqual({
      credential: "[redacted]",
      session: "[redacted]"
    })
  })

  it("redacts nested strings and keeps ordinary text intact", () => {
    expect(
      redactValue({ context: { detail: "Bearer top-secret-value", note: "plain text" } })
    ).toEqual({ context: { detail: "Bearer [redacted]", note: "plain text" } })
    expect(redactFreeText("signed in at 08:00:00, all good")).toBe(
      "signed in at 08:00:00, all good"
    )
    expect(redactFreeText("from 203.0.113.42 by ming@school.edu")).toBe(
      "from 203.0.113.*** by m***@school.edu"
    )
  })
})

describe("POST /api/auth/secure-signout (C F1)", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("rejects a POST with no provenance headers", async () => {
    const { POST } = await import("@/app/api/auth/secure-signout/route")
    const response = await POST(
      new Request("http://localhost:3000/api/auth/secure-signout", { method: "POST" })
    )
    expect(response.status).toBe(403)
    expect(routeMocks.signOut).not.toHaveBeenCalled()
  })

  it("rejects a POST that only has Sec-Fetch-Site", async () => {
    const { POST } = await import("@/app/api/auth/secure-signout/route")
    const response = await POST(
      new Request("http://localhost:3000/api/auth/secure-signout", {
        method: "POST",
        headers: { "sec-fetch-site": "same-origin" }
      })
    )
    expect(response.status).toBe(403)
    expect(routeMocks.signOut).not.toHaveBeenCalled()
  })

  it("signs out a same-origin fetch", async () => {
    const { POST } = await import("@/app/api/auth/secure-signout/route")
    const response = await POST(
      new Request("http://localhost:3000/api/auth/secure-signout", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "sec-fetch-site": "same-origin"
        }
      })
    )
    expect(response.status).toBe(204)
    expect(routeMocks.signOut).toHaveBeenCalledTimes(1)
  })
})

describe("POST /api/internal/log-retention placeholder token (A-1)", () => {
  it("returns 503 for the .env.example placeholder instead of 401", async () => {
    vi.stubEnv("LOG_RETENTION_TOKEN", "replace-with-random-log-retention-token")
    const { POST } = await import("@/app/api/internal/log-retention/route")
    const response = await POST(
      new Request("http://localhost:3000/api/internal/log-retention", {
        method: "POST",
        headers: { authorization: "Bearer replace-with-random-log-retention-token" }
      })
    )
    expect(response.status).toBe(503)
  })
})
