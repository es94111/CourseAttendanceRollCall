import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// 第六輪 Code Review 修復的回歸測試：重複參數 TLS 繞過（B-1／D-6R1）
// 與同批 Low 殘留（D-6R2／D-6R3／D-6R4、A L1、B Low、C Low-1、E Low-3）。

import {
  databaseUrlRequiresTls,
  enforceDatabaseTls,
  parseKeyValueConnectionString
} from "@/lib/db-url"
import { redactFreeText } from "@/lib/logger"
import { getRagicConfig } from "@/lib/ragic"
import { isLowEntropySecret } from "@/lib/secrets"

import { isExpectedCronPath } from "../../../scripts/cron-config.mjs"

describe("enforceDatabaseTls rejects duplicate parameters (B-1 / D-6R1)", () => {
  it("rejects a strong sslmode followed by a weak one", () => {
    // pg 取最後一個值，searchParams.get() 取第一個：只檢查第一個值時，
    // 檢查看到 require、實際連線用 disable，TLS 強制被靜默繞過。
    expect(() =>
      enforceDatabaseTls("postgresql://u:p@db.example.com:5432/db?sslmode=require&sslmode=disable")
    ).toThrow(/重複/)
    expect(() =>
      enforceDatabaseTls("postgresql://u:p@db.example.com:5432/db?sslmode=verify-full&sslmode=")
    ).toThrow(/重複/)
    expect(
      databaseUrlRequiresTls(
        "postgresql://u:p@db.example.com:5432/db?sslmode=require&sslmode=disable"
      )
    ).toBe(true)
  })

  it("rejects duplicate host / hostaddr values", () => {
    expect(() =>
      enforceDatabaseTls("postgresql://u:p@localhost:5432/db?hostaddr=127.0.0.1&hostaddr=8.8.8.8")
    ).toThrow(/重複/)
    expect(() =>
      enforceDatabaseTls("postgresql://u:p@localhost:5432/db?host=127.0.0.1&host=8.8.8.8")
    ).toThrow(/重複/)
    expect(
      databaseUrlRequiresTls(
        "postgresql://u:p@localhost:5432/db?hostaddr=127.0.0.1&hostaddr=8.8.8.8"
      )
    ).toBe(true)
  })

  it("still accepts single-value connection strings", () => {
    expect(enforceDatabaseTls("postgresql://u:p@db.example.com:5432/db?sslmode=require")).toBe(
      "postgresql://u:p@db.example.com:5432/db?sslmode=require"
    )
    expect(enforceDatabaseTls("postgresql://u:p@db.example.com:5432/db")).toContain(
      "sslmode=require"
    )
    expect(databaseUrlRequiresTls("postgresql://u:p@localhost:5432/db")).toBe(false)
  })
})

describe("key-value parsing ignores empty duplicates (D-6R2)", () => {
  it("keeps the previous non-empty value when a later key is empty", () => {
    expect(parseKeyValueConnectionString("host=db.example.edu host= dbname=x")).toMatchObject({
      host: "db.example.edu"
    })
    expect(parseKeyValueConnectionString("PASSWORD=placeholder PASSWORD= dbname=x")).toMatchObject({
      password: "placeholder"
    })
    // 只有空值時仍為空字串，不憑空生出主機。
    expect(parseKeyValueConnectionString("host= dbname=x")).toMatchObject({ host: "" })
  })

  it("takes the last non-empty value, like libpq", () => {
    expect(
      parseKeyValueConnectionString("host=db.example.edu host=localhost dbname=x")
    ).toMatchObject({ host: "localhost" })
  })

  it("enforceDatabaseTls no longer lets an empty duplicate hide a remote host", () => {
    expect(() => enforceDatabaseTls("host=db.example.edu host= dbname=rollcall")).toThrow(
      /sslmode=require/
    )
    expect(enforceDatabaseTls("host=localhost host= dbname=rollcall")).toBe(
      "host=localhost host= dbname=rollcall"
    )
  })
})

describe("redactFreeText long-code and session forms (D-6R3 / D-6R4)", () => {
  it("redacts access_code and other longer-than-code parameters in bare and JSON forms", () => {
    expect(redactFreeText('{"access_code": "oauth-secret-123"}')).toBe(
      '{"access_code": "[redacted]"}'
    )
    expect(redactFreeText("login failed: access_code=oauth-secret-123")).toBe(
      "login failed: access_code=[redacted]"
    )
    expect(redactFreeText('{"authorization_code": "abc123"}')).toBe(
      '{"authorization_code": "[redacted]"}'
    )
    expect(redactFreeText("auth_code=abc123")).toBe("auth_code=[redacted]")
  })

  it("redacts bare session parameters like the query and JSON forms already did", () => {
    expect(redactFreeText("Cookie: session=aaa; token=bbb")).toBe(
      "Cookie: session=[redacted]; token=[redacted]"
    )
    expect(redactFreeText("session=aaa")).toBe("session=[redacted]")
  })

  it("still keeps a bare code and error codes readable, and does not touch postcode", () => {
    expect(redactFreeText("request failed: code=200")).toBe("request failed: code=200")
    expect(redactFreeText('{"code": "NOT_ENROLLED"}')).toBe('{"code": "NOT_ENROLLED"}')
    expect(redactFreeText('{"postcode": "100", "access_code": "abc"}')).toBe(
      '{"postcode": "100", "access_code": "[redacted]"}'
    )
    expect(redactFreeText("address postcode=100")).toBe("address postcode=100")
    // sessionId、tokenized 這類只是「含有」字尾的參數名仍不誤傷。
    expect(redactFreeText("sessionId=abc123")).toBe("sessionId=abc123")
  })
})

describe("low-entropy check with a prefixed repeated unit (A L1)", () => {
  it("flags a repeated unit even with a short prefix in front of it", () => {
    // 第六輪 A 組實算案例：前綴一個字元即可繞過舊檢查（只認第 0 字元起）。
    expect(isLowEntropySecret(`X${"s3cr3t-k3y-2026!".repeat(3)}`)).toBe(true)
    expect(isLowEntropySecret(`q${"a1b2c3d4e5f6g7h8i".repeat(3)}`)).toBe(true)
    expect(isLowEntropySecret(`prefix-${"k7Qw9x2ZpL4mN8vB3tR6yH1j".repeat(2)}`)).toBe(true)
  })

  it("does not flag random secrets or short tail repetitions", () => {
    expect(isLowEntropySecret("k7Qw9x2ZpL4mN8vB3tR6yH1jF5dS0aG9eW2")).toBe(false)
    // base64 padding 的 "==" 只有兩個字元，不到全長一半，不算低熵。
    expect(isLowEntropySecret("k7Qw9x2ZpL4mN8vB3tR6yH1jF5dS0aG9eW2==")).toBe(false)
  })
})

describe("cron target path pinning (B Low)", () => {
  it("only accepts the exact expected internal endpoint path", () => {
    expect(
      isExpectedCronPath(
        new URL("http://127.0.0.1:3000/api/internal/log-retention"),
        "/api/internal/log-retention"
      )
    ).toBe(true)
    expect(
      isExpectedCronPath(
        new URL("http://127.0.0.1:3000/api/internal/ragic/worker"),
        "/api/internal/log-retention"
      )
    ).toBe(false)
    expect(
      isExpectedCronPath(
        new URL("http://127.0.0.1:3000/api/internal/log-retention/"),
        "/api/internal/log-retention"
      )
    ).toBe(false)
    expect(
      isExpectedCronPath(new URL("http://127.0.0.1:3000/api/other"), "/api/internal/log-retention")
    ).toBe(false)
  })
})

describe("Ragic path segments reject dot segments (B Low)", () => {
  const fieldNames = [
    "RAGIC_FIELD_COURSE_NAME",
    "RAGIC_FIELD_COURSE_ID",
    "RAGIC_FIELD_SESSION_ID",
    "RAGIC_FIELD_STUDENT_ID",
    "RAGIC_FIELD_STUDENT_CODE",
    "RAGIC_FIELD_STUDENT_NAME",
    "RAGIC_FIELD_SESSION_DATE",
    "RAGIC_FIELD_SESSION_STATUS",
    "RAGIC_FIELD_STATUS",
    "RAGIC_FIELD_ATTENDED_AT",
    "RAGIC_FIELD_IS_MANUAL",
    "RAGIC_FIELD_SYNC_KEY",
    "RAGIC_FIELD_LAST_SYNCED_AT"
  ]

  beforeEach(() => {
    vi.stubEnv("RAGIC_ENABLED", "true")
    vi.stubEnv("RAGIC_BASE_URL", "https://www.ragic.com")
    vi.stubEnv("RAGIC_API_KEY", "test-api-key")
    vi.stubEnv("RAGIC_ACCOUNT", "demo")
    vi.stubEnv("RAGIC_TAB_FOLDER", "attendance")
    vi.stubEnv("RAGIC_SHEET_INDEX", "1")
    for (const name of fieldNames) vi.stubEnv(name, "1000001")
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it("rejects .. segments in the tab folder and account", () => {
    vi.stubEnv("RAGIC_TAB_FOLDER", "../attendance")
    expect(() => getRagicConfig()).toThrow(/不可包含/)
    vi.stubEnv("RAGIC_TAB_FOLDER", "a/../b")
    expect(() => getRagicConfig()).toThrow(/不可包含/)
    vi.stubEnv("RAGIC_TAB_FOLDER", "attendance")
    vi.stubEnv("RAGIC_ACCOUNT", "..")
    expect(() => getRagicConfig()).toThrow(/不可包含/)
  })

  it("still accepts a nested tab folder without dot segments", () => {
    vi.stubEnv("RAGIC_TAB_FOLDER", "2026/attendance")
    expect(getRagicConfig().tabFolder).toBe("2026/attendance")
  })
})
