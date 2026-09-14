import { describe, expect, it } from "vitest"
import { resolveManualAttendedAt } from "@/lib/attendance-time"

describe("resolveManualAttendedAt", () => {
  const existing = new Date("2026-09-15T00:03:27.000Z")

  it("keeps the stored check-in time when the status changes", () => {
    expect(
      resolveManualAttendedAt({ status: "absent", current: existing, sessionStatus: "closed" })
    ).toEqual(existing)
    expect(
      resolveManualAttendedAt({ status: "leave", current: existing, sessionStatus: "active" })
    ).toEqual(existing)
  })

  it("only adds a check-in time for check-in statuses on a running session", () => {
    expect(
      resolveManualAttendedAt({ status: "on_time", current: null, sessionStatus: "active" })
    ).toBeInstanceOf(Date)
    expect(
      resolveManualAttendedAt({ status: "late", current: null, sessionStatus: "active" })
    ).toBeInstanceOf(Date)
  })

  it("does not guess a check-in time for finished sessions or non check-in statuses", () => {
    for (const sessionStatus of ["closed", "expired", "voided"]) {
      expect(
        resolveManualAttendedAt({ status: "on_time", current: null, sessionStatus })
      ).toBeNull()
    }
    for (const status of ["absent", "leave"]) {
      expect(resolveManualAttendedAt({ status, current: null, sessionStatus: "active" })).toBeNull()
    }
    expect(
      resolveManualAttendedAt({ status: "on_time", current: null, sessionStatus: null })
    ).toBeInstanceOf(Date)
  })
})
