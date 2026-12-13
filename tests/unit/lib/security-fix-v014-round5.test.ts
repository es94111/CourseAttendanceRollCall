import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// 第五輪修復的單元／路由測試：sessions 撤銷交易內重查已在
// tests/integration/admin-user-mutations.test.ts；點名退選重查在
// tests/integration/attendance.test.ts；Ragic 重查在
// tests/integration/ragic-admin-run.test.ts。

const mocks = vi.hoisted(() => ({
  signOut: vi.fn(async () => undefined),
  verifyTurnstileToken: vi.fn(async () => ({ success: true, errorCodes: [] as string[] })),
  verificationTokenCreate: vi.fn(async () => ({})),
  verificationTokenDeleteMany: vi.fn(async () => ({ count: 0 })),
  userFindUnique: vi.fn(async () => ({ role: "admin" })),
  cookieValue: null as string | null
}))

vi.mock("@/lib/auth", () => ({
  auth: vi.fn(async () => null),
  signIn: vi.fn(),
  signOut: mocks.signOut
}))
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ origin: "http://localhost:3000" })),
  cookies: vi.fn(async () => ({
    get: (name: string) =>
      name === "turnstile-verified" && mocks.cookieValue ? { value: mocks.cookieValue } : undefined
  }))
}))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    verificationToken: {
      create: mocks.verificationTokenCreate,
      deleteMany: mocks.verificationTokenDeleteMany
    },
    user: { findUnique: mocks.userFindUnique }
  }
}))
vi.mock("@/lib/turnstile", () => ({
  isTurnstileEnabledSafe: () => true,
  getTurnstileSiteKeySafe: () => "site-key",
  verifyTurnstileToken: mocks.verifyTurnstileToken
}))

import { POST as secureSignoutPOST } from "@/app/api/auth/secure-signout/route"
import { POST as turnstileVerifyPOST } from "@/app/api/auth/turnstile-verify/route"
import { recheckAdminRole } from "@/lib/admin-users"
import {
  databaseUrlRequiresTls,
  enforceDatabaseTls,
  parseKeyValueConnectionString
} from "@/lib/db-url"
import { redactFreeText } from "@/lib/logger"
import { resetRateLimits } from "@/lib/rate-limit"
import { isLowEntropySecret } from "@/lib/secrets"
import {
  buildTurnstileVerificationProof,
  issueTurnstileVerification,
  purgeExpiredTurnstileVerifications,
  revokeTurnstileVerification,
  TURNSTILE_VERIFICATION_COOKIE
} from "@/lib/turnstile-verification"

afterEach(() => {
  vi.unstubAllEnvs()
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.cookieValue = null
  mocks.userFindUnique.mockResolvedValue({ role: "admin" })
  mocks.verificationTokenDeleteMany.mockResolvedValue({ count: 0 })
  resetRateLimits()
})

describe("low-entropy secrets with long repeated units (A L1)", () => {
  it("rejects a 17-character unit repeated three times", () => {
    // 17 種字元、Shannon 熵約 4.1 位元、沒有 8 字元連續序列：
    // 舊規則（單元 ≤16）放過，實際資訊量只有 17 字元。
    expect(isLowEntropySecret("a1b2c3d4e5f6g7h8i".repeat(3))).toBe(true)
  })

  it("rejects a 24-character unit repeated twice", () => {
    expect(isLowEntropySecret("k7Qw9x2ZpL4mN8vB3tR6yH1j".repeat(2))).toBe(true)
  })

  it("still accepts a random secret", () => {
    expect(isLowEntropySecret("k7Qw9x2ZpL4mN8vB3tR6yH1jF5dS0aG9eW2")).toBe(false)
  })
})

describe("database TLS with host/hostaddr (B Low-2 / D Low-1 / D Low-2)", () => {
  it("lowercases key-value keys so HOST=/SSLMODE= are read", () => {
    const kv = parseKeyValueConnectionString(
      "HOST=db.example.edu DBNAME=rollcall SSLMODE=require PASSWORD=x"
    )
    expect(kv).toEqual({
      host: "db.example.edu",
      dbname: "rollcall",
      sslmode: "require",
      password: "x"
    })
  })

  it("preserves verify-ca and verify-full instead of downgrading to require", () => {
    expect(
      enforceDatabaseTls("postgresql://u:p@db.example.edu:5432/rollcall?sslmode=verify-full")
    ).toContain("sslmode=verify-full")
    expect(
      enforceDatabaseTls("postgresql://u:p@db.example.edu:5432/rollcall?sslmode=verify-full")
    ).not.toContain("sslmode=require")
    expect(
      enforceDatabaseTls("postgresql://u:p@db.example.edu:5432/rollcall?sslmode=verify-ca")
    ).toContain("sslmode=verify-ca")
    expect(enforceDatabaseTls("host=db.example.edu dbname=rollcall sslmode=verify-ca")).toBe(
      "host=db.example.edu dbname=rollcall sslmode=verify-ca"
    )
    expect(databaseUrlRequiresTls("host=db.example.edu dbname=rollcall sslmode=verify-full")).toBe(
      false
    )
  })

  it("still upgrades weak or missing sslmode to require for remote hosts", () => {
    for (const sslmode of ["disable", "allow", "prefer", "no-verify"]) {
      expect(
        enforceDatabaseTls(`postgresql://u:p@db.example.edu:5432/rollcall?sslmode=${sslmode}`)
      ).toContain("sslmode=require")
    }
    expect(enforceDatabaseTls("postgresql://u:p@db.example.edu:5432/rollcall")).toContain(
      "sslmode=require"
    )
  })

  it("uses hostaddr as the real connection target in URL form", () => {
    // 主機名是遠端、hostaddr 是回環：分類不一致，直接拒絕。
    expect(() =>
      enforceDatabaseTls("postgresql://u:p@db.example.edu:5432/rollcall?hostaddr=127.0.0.1")
    ).toThrow(/不一致/)
    expect(
      databaseUrlRequiresTls("postgresql://u:p@db.example.edu:5432/rollcall?hostaddr=127.0.0.1")
    ).toBe(true)
    // 兩者都是遠端：以 hostaddr 判斷，強制 TLS。
    expect(
      enforceDatabaseTls("postgresql://u:p@db.example.edu:5432/rollcall?hostaddr=8.8.8.8")
    ).toContain("sslmode=require")
    // 兩者都是內部：不強制。
    expect(
      enforceDatabaseTls("postgresql://u:p@localhost:5432/rollcall?hostaddr=127.0.0.1")
    ).not.toContain("sslmode")
  })

  it("uses hostaddr as the real connection target in key-value form", () => {
    expect(() =>
      enforceDatabaseTls("host=db.example.edu hostaddr=127.0.0.1 dbname=rollcall")
    ).toThrow(/不一致/)
    expect(enforceDatabaseTls("host=localhost hostaddr=127.0.0.1 dbname=rollcall")).toBe(
      "host=localhost hostaddr=127.0.0.1 dbname=rollcall"
    )
    // host 是服務名（內部寫法）、hostaddr 是公有 IP：分類不一致，拒絕。
    expect(() => enforceDatabaseTls("host=db hostaddr=8.8.8.8 dbname=rollcall")).toThrow(/不一致/)
    expect(databaseUrlRequiresTls("host=db hostaddr=8.8.8.8 dbname=rollcall")).toBe(true)
    // host 是服務名、hostaddr 是內部 IP：都是內部，不強制。
    expect(databaseUrlRequiresTls("host=db hostaddr=10.0.0.5 dbname=rollcall")).toBe(false)
  })
})

describe("redactFreeText bracket, fragment, bare and JSON secrets (D Low-3)", () => {
  it("redacts bracketed parameters", () => {
    expect(redactFreeText("https://example.test/cb?user[token]=abc&next=/home")).toBe(
      "https://example.test/cb?user[token]=[redacted]&next=/home"
    )
    expect(redactFreeText("https://example.test/cb?data[password]=abc")).toBe(
      "https://example.test/cb?data[password]=[redacted]"
    )
  })

  it("redacts secrets in the URL fragment", () => {
    expect(redactFreeText("https://example.test/cb#token=abc123")).toBe(
      "https://example.test/cb#token=[redacted]"
    )
  })

  it("redacts bare token parameters outside a query string", () => {
    expect(redactFreeText("login failed: token=abc123, retry later")).toBe(
      "login failed: token=[redacted], retry later"
    )
    expect(redactFreeText("Cookie: session=aaa; token=bbb")).toBe(
      "Cookie: session=[redacted]; token=[redacted]"
    )
  })

  it("redacts JSON-form secrets", () => {
    expect(redactFreeText('{"token": "abc123", "user": "ming"}')).toBe(
      '{"token": "[redacted]", "user": "ming"}'
    )
    expect(redactFreeText('{"access_token":"abc123"}')).toBe('{"access_token":"[redacted]"}')
  })

  it("does not redact postcode or error codes", () => {
    expect(redactFreeText("https://example.test/cb?postcode=100&next=/home")).toBe(
      "https://example.test/cb?postcode=100&next=/home"
    )
    expect(redactFreeText("address postcode=100")).toBe("address postcode=100")
    expect(redactFreeText('{"postcode": "100", "code": "NOT_ENROLLED"}')).toBe(
      '{"postcode": "100", "code": "NOT_ENROLLED"}'
    )
    expect(redactFreeText("request failed: code=200")).toBe("request failed: code=200")
    // 但 ?code= 仍是 OAuth code，要遮蔽。
    expect(redactFreeText("https://example.test/cb?code=abc123&state=xyz")).toBe(
      "https://example.test/cb?code=[redacted]&state=xyz"
    )
  })
})

describe("expired Turnstile purge counts (A L2)", () => {
  type Row = { identifier: string; token: string; expires: Date }
  function fakeClient() {
    const rows = new Map<string, Row>()
    return {
      rows,
      client: {
        verificationToken: {
          create: async ({ data }: { data: Row }) => {
            rows.set(`${data.identifier}:${data.token}`, data)
            return data
          },
          deleteMany: async ({
            where
          }: {
            where: { identifier: string; token?: string; expires?: { gt: Date } | { lt: Date } }
          }) => {
            let count = 0
            for (const [key, row] of [...rows]) {
              if (row.identifier !== where.identifier) continue
              if (where.token !== undefined && row.token !== where.token) continue
              if (where.expires && "lt" in where.expires && !(row.expires < where.expires.lt))
                continue
              if (where.expires && "gt" in where.expires && !(row.expires > where.expires.gt))
                continue
              rows.delete(key)
              count += 1
            }
            return { count }
          }
        }
      }
    }
  }

  it("returns how many verification and widget-token records were purged", async () => {
    const { client } = fakeClient()
    await issueTurnstileVerification(client, 1_000)
    await issueTurnstileVerification(client, 1_000)
    expect(await purgeExpiredTurnstileVerifications(client, 1_000 + 6 * 60 * 1000)).toEqual({
      verificationDeleted: 2,
      widgetTokenDeleted: 0
    })
  })

  it("revokes an unused verification record exactly once (C3)", async () => {
    const { client, rows } = fakeClient()
    const issued = await issueTurnstileVerification(client, 1_000)
    expect(rows.size).toBe(1)
    expect(await revokeTurnstileVerification(issued.cookieValue, client, 1_000)).toBe(true)
    expect(rows.size).toBe(0)
    expect(await revokeTurnstileVerification(issued.cookieValue, client, 1_000)).toBe(false)
  })
})

describe("recheckAdminRole (E L3)", () => {
  it("reads the current role, not the route-layer snapshot", async () => {
    expect(await recheckAdminRole("admin-1")).toBe(true)
    mocks.userFindUnique.mockResolvedValue({ role: "user" })
    expect(await recheckAdminRole("admin-1")).toBe(false)
    mocks.userFindUnique.mockResolvedValue(null as never)
    expect(await recheckAdminRole("admin-1")).toBe(false)
  })
})

describe("POST /api/auth/secure-signout clears Turnstile state (C3)", () => {
  function signoutRequest() {
    return new Request("http://localhost:3000/api/auth/secure-signout", {
      method: "POST",
      headers: { origin: "http://localhost:3000", "sec-fetch-site": "same-origin" }
    })
  }

  it("revokes the unused verification record and clears the cookie", async () => {
    mocks.cookieValue = buildTurnstileVerificationProof("nonce-1", Date.now() + 60_000)
    mocks.verificationTokenDeleteMany.mockResolvedValue({ count: 1 })

    const response = await secureSignoutPOST(signoutRequest())

    expect(response.status).toBe(204)
    expect(mocks.signOut).toHaveBeenCalledTimes(1)
    expect(mocks.verificationTokenDeleteMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ identifier: "turnstile-verification" })
    })
    const setCookie = response.headers.get("set-cookie") ?? ""
    expect(setCookie).toContain(`${TURNSTILE_VERIFICATION_COOKIE}=`)
    expect(setCookie).toMatch(/Max-Age=0/i)
    expect(setCookie).toMatch(/Path=\/api\/auth/i)
  })

  it("still signs out and clears the cookie when there is no verification record", async () => {
    const response = await secureSignoutPOST(signoutRequest())

    expect(response.status).toBe(204)
    expect(mocks.signOut).toHaveBeenCalledTimes(1)
    expect(mocks.verificationTokenDeleteMany).not.toHaveBeenCalled()
    expect(response.headers.get("set-cookie") ?? "").toContain(`${TURNSTILE_VERIFICATION_COOKIE}=`)
  })
})

describe("POST /api/auth/turnstile-verify rate limit by source network (C1)", () => {
  function verifyRequest(ip: string, token: string) {
    return new Request("http://localhost:3000/api/auth/turnstile-verify", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
        host: "localhost:3000",
        "cf-connecting-ip": ip
      },
      body: JSON.stringify({ token })
    })
  }

  it("shares one limit across IPv6 addresses in the same /64", async () => {
    // 同一 /64 的兩個位址輪替呼叫：前 10 次放行，第 11 次限流。
    for (let index = 0; index < 10; index += 1) {
      const ip = index % 2 === 0 ? "2001:db8::1" : "2001:db8::2"
      const response = await turnstileVerifyPOST(verifyRequest(ip, `widget-token-${index}`))
      expect(response.status).toBe(200)
    }
    const limited = await turnstileVerifyPOST(verifyRequest("2001:db8::3", "widget-token-10"))
    expect(limited.status).toBe(429)
  })
})
