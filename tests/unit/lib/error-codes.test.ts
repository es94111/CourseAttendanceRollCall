import { describe, expect, it } from "vitest"
import {
  defaultCodeForStatus,
  ERROR_CODE_META,
  errorCodeLabel,
  errorCodeSeverity,
  errorCodeStudentHint
} from "@/lib/error-codes"

describe("defaultCodeForStatus", () => {
  it("maps common HTTP status codes to stable error codes", () => {
    expect(defaultCodeForStatus(401)).toBe("AUTH_REQUIRED")
    expect(defaultCodeForStatus(403)).toBe("FORBIDDEN")
    expect(defaultCodeForStatus(404)).toBe("NOT_FOUND")
    expect(defaultCodeForStatus(409)).toBe("CONFLICT")
    expect(defaultCodeForStatus(413)).toBe("PAYLOAD_TOO_LARGE")
    expect(defaultCodeForStatus(415)).toBe("UNSUPPORTED_MEDIA_TYPE")
    expect(defaultCodeForStatus(429)).toBe("RATE_LIMITED")
    expect(defaultCodeForStatus(500)).toBe("INTERNAL_ERROR")
  })

  it("falls back to VALIDATION_ERROR for unmapped statuses (e.g. plain 400)", () => {
    expect(defaultCodeForStatus(400)).toBe("VALIDATION_ERROR")
    expect(defaultCodeForStatus(999)).toBe("VALIDATION_ERROR")
  })
})

describe("error code catalog lookups", () => {
  it("every catalog entry has a non-empty label and student hint", () => {
    for (const [code, meta] of Object.entries(ERROR_CODE_META)) {
      expect(meta.label, `${code} label`).not.toBe("")
      expect(meta.studentHint, `${code} studentHint`).not.toBe("")
      expect(["info", "warning", "error", "critical"]).toContain(meta.severity)
    }
  })

  it("every catalog entry has an English label and student hint", () => {
    for (const [code, meta] of Object.entries(ERROR_CODE_META)) {
      expect(meta.labelEn, `${code} labelEn`).toMatch(/^[\x20-\x7E]+$/)
      expect(meta.studentHintEn, `${code} studentHintEn`).toMatch(/^[\x20-\x7E]+$/)
    }
  })

  it("returns English labels and hints when requested", () => {
    expect(errorCodeLabel("SESSION_CLOSED", "en")).toBe("Roll call closed")
    expect(errorCodeStudentHint("TOKEN_INVALID", "en")).toBe(
      "The QR code is invalid or has expired"
    )
    expect(errorCodeStudentHint("SOME_UNKNOWN_CODE", "en")).toBe("An unexpected error occurred")
  })

  it("returns the catalog label for a known code and the raw code for unknown ones", () => {
    expect(errorCodeLabel("SESSION_CLOSED")).toBe("點名已關閉")
    expect(errorCodeLabel("SOME_UNKNOWN_CODE")).toBe("SOME_UNKNOWN_CODE")
  })

  it("returns the catalog severity for a known code and a safe default for unknown ones", () => {
    expect(errorCodeSeverity("INTERNAL_ERROR")).toBe("critical")
    expect(errorCodeSeverity("AUTH_REQUIRED")).toBe("info")
    expect(errorCodeSeverity("SOME_UNKNOWN_CODE")).toBe("error")
  })

  it("returns a student-safe hint for a known code and a generic fallback for unknown ones", () => {
    expect(errorCodeStudentHint("TOKEN_INVALID")).toBe("QR Code 已失效或逾期")
    expect(errorCodeStudentHint("SOME_UNKNOWN_CODE")).toBe("發生未預期的錯誤")
  })
})
