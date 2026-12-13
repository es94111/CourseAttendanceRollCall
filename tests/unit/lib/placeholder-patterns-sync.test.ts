import { readFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { isLowEntropySecret, PLACEHOLDER_SECRET_PATTERNS } from "@/lib/secrets"

import {
  isAllowedCronHost,
  isLocalHttpUrl,
  isLowEntropyToken,
  isValidCronToken,
  PLACEHOLDER_TOKEN_PATTERNS
} from "../../../scripts/cron-config.mjs"

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("placeholder patterns stay in sync (A L3)", () => {
  it("uses the same pattern list in src/lib/secrets.ts and scripts/cron-config.mjs", () => {
    expect([...PLACEHOLDER_TOKEN_PATTERNS]).toEqual([...PLACEHOLDER_SECRET_PATTERNS])
  })

  it("does not keep a second hand-copied list in either cron script", () => {
    for (const script of ["ragic-sync-cron.mjs", "log-retention-cron.mjs"]) {
      const content = readFileSync(join(process.cwd(), "scripts", script), "utf8")
      expect(content).not.toContain("PLACEHOLDER_TOKEN_PATTERNS = [")
      expect(content).toContain('from "./cron-config.mjs"')
    }
  })
})

describe("low-entropy checks stay in sync (A Low-2 / B Low-2)", () => {
  it("applies the same rule in src/lib/secrets.ts and scripts/cron-config.mjs", () => {
    const cases = [
      "a".repeat(48),
      "ab".repeat(24),
      "abcdefgh".repeat(6),
      "abcdefghijklmnop".repeat(3),
      // 第五輪 A L1：17 字元以上單元的重複也要攔（兩邊規則一致）。
      "a1b2c3d4e5f6g7h8i".repeat(3),
      "k7Qw9x2ZpL4mN8vB3tR6yH1j".repeat(2),
      // 第六輪 A L1：重複單元前多一個字元前綴也要攔（兩邊規則一致）。
      `X${"s3cr3t-k3y-2026!".repeat(3)}`,
      `q${"a1b2c3d4e5f6g7h8i".repeat(3)}`,
      `prefix-${"k7Qw9x2ZpL4mN8vB3tR6yH1j".repeat(2)}`,
      "1234567890".repeat(5),
      "qwertyuiop".repeat(5),
      "asdfghjkl".repeat(5),
      "k7Qw9x2ZpL4mN8vB3tR6yH1jF5dS0aG9eW2"
    ]
    for (const value of cases) {
      expect(isLowEntropyToken(value)).toBe(isLowEntropySecret(value))
    }
  })
})

describe("cron host allow-list (B Low-1 / Low-2 / Low-5)", () => {
  it("compares origin (protocol + host + port), not just hostname", () => {
    vi.stubEnv("NEXTAUTH_URL", "https://example.test")
    expect(isAllowedCronHost(new URL("https://example.test/api/internal/log-retention"))).toBe(true)
    // 同主機不同埠號：不得放行。
    expect(isAllowedCronHost(new URL("https://example.test:8443/api"))).toBe(false)
    // 同主機不同協定：不得放行。
    expect(isAllowedCronHost(new URL("http://example.test/api"))).toBe(false)
    expect(isAllowedCronHost(new URL("https://evil.example.test/api"))).toBe(false)
  })

  it("treats loopback hosts as the same host only with the same protocol and port", () => {
    vi.stubEnv("NEXTAUTH_URL", "http://localhost:3000")
    expect(isAllowedCronHost(new URL("http://127.0.0.1:3000/api"))).toBe(true)
    expect(isAllowedCronHost(new URL("http://[::1]:3000/api"))).toBe(true)
    expect(isAllowedCronHost(new URL("http://127.0.0.1:4000/api"))).toBe(false)
    expect(isAllowedCronHost(new URL("https://127.0.0.1:3000/api"))).toBe(false)
  })

  it("fails closed when NEXTAUTH_URL is set but invalid (B Low-1)", () => {
    vi.stubEnv("NEXTAUTH_URL", "not a url :::")
    expect(isAllowedCronHost(new URL("https://example.test/api"))).toBe(false)
  })

  it("fails closed when NEXTAUTH_URL is unset, except for loopback (B Low-1)", () => {
    vi.stubEnv("NEXTAUTH_URL", "")
    vi.stubEnv("AUTH_URL", "")
    expect(isAllowedCronHost(new URL("https://example.test/api"))).toBe(false)
    expect(isAllowedCronHost(new URL("http://localhost:3000/api"))).toBe(true)
    expect(isAllowedCronHost(new URL("http://127.0.0.1:3000/api"))).toBe(true)
    // 第五輪 B Low-1：未設定時只允許開發預設來源 http://localhost:3000，
    // 任意埠號、https 回環、預設埠（80）一律拒絕。
    expect(isAllowedCronHost(new URL("http://127.0.0.1:4000/api"))).toBe(false)
    expect(isAllowedCronHost(new URL("https://127.0.0.1:3000/api"))).toBe(false)
    expect(isAllowedCronHost(new URL("http://localhost/api"))).toBe(false)
    expect(isAllowedCronHost(new URL("http://[::1]:3000/api"))).toBe(true)
    expect(isAllowedCronHost(new URL("http://[::1]:8080/api"))).toBe(false)
  })

  it("allows plain HTTP only on loopback, including bare ::1 (B Low-5)", () => {
    expect(isLocalHttpUrl(new URL("http://[::1]:3000/api"))).toBe(true)
    expect(isLocalHttpUrl(new URL("http://localhost:3000/api"))).toBe(true)
    expect(isLocalHttpUrl(new URL("http://127.0.0.1:3000/api"))).toBe(true)
    expect(isLocalHttpUrl(new URL("https://localhost:3000/api"))).toBe(false)
    expect(isLocalHttpUrl(new URL("http://example.test/api"))).toBe(false)
  })
})

describe("cron token validation", () => {
  it("rejects placeholder and low-entropy tokens", () => {
    expect(isValidCronToken("replace-with-random-log-retention-token")).toBe(false)
    expect(isValidCronToken("a".repeat(48))).toBe(false)
    expect(isValidCronToken("short")).toBe(false)
    expect(isValidCronToken("k7Qw9x2ZpL4mN8vB3tR6yH1jF5dS0aG9eW2")).toBe(true)
  })
})
