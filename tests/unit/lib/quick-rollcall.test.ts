import { describe, expect, it } from "vitest"
import { defaultPresets, validPresets } from "@/lib/quick-rollcall"
import { rollCallSummary, tallyRollCall } from "@/lib/rollcall-summary"
import { attendanceStatus } from "@/lib/session-expiry"
import { todayCourseStart } from "@/lib/time"
import { handoffSchema, openSessionSchema } from "@/lib/validation"
import nextConfig from "../../../next.config"

describe("quick roll calls", () => {
  it("permits the same-origin scanner on the login and check-in pages", async () => {
    const routes = await nextConfig.headers?.()
    expect(routes?.find((r) => r.source === "/:scanner(login|checkin)")?.headers).toContainEqual({
      key: "Permissions-Policy",
      value: "camera=(self), microphone=(), geolocation=()"
    })
  })
  const start = todayCourseStart("09:00", new Date("2026-12-30T17:00:00Z"))
  it.each([
    ["08:59:59", "on_time"],
    ["09:10:00", "on_time"],
    ["09:10:01", "late"],
    ["09:11:00", "late"]
  ])("at %s reports %s in Taipei regardless of window", (time, status) => {
    expect(start.toISOString()).toBe("2026-12-31T01:00:00.000Z")
    expect(attendanceStatus(new Date(`2026-12-31T${time}+08:00`), start, 10)).toBe(status)
  })
  it("leaves absent and excused out of present and pending", () => {
    const rows = tallyRollCall(
      [
        { status: "on_time", count: 3 },
        { status: "late" },
        { status: "leave" },
        { status: "absent" }
      ],
      8
    )
    expect(rollCallSummary(rows)).toEqual({ present: 4, remaining: 2, percent: 50 })
    expect(rollCallSummary(tallyRollCall([], 0))).toEqual({ present: 0, remaining: 0, percent: 0 })
  })
  it("accepts custom presets and rejects malformed or duplicate values", () => {
    const saved = {
      ...defaultPresets(),
      slots: [2, 12, 1440],
      minutes: 12,
      lateThresholdMinutes: 0
    }
    expect(validPresets(saved)).toBe(true)
    for (const slots of [[], [5, 5, 12], [9], [0, 12], [1.1, 12], [12, 1441]])
      expect(validPresets({ ...saved, slots })).toBe(false)
    expect(validPresets({ ...saved, startTime: "24:00" })).toBe(false)
    expect(validPresets({ ...saved, lateThresholdMinutes: -1 })).toBe(false)
  })
  it("limits delegated input to the handoff id and enforces a bounded session", () => {
    expect(handoffSchema.safeParse({ action: "start", id: "a", courseId: "b" }).success).toBe(false)
    expect(
      handoffSchema.safeParse({ action: "start", id: "a", officialStartTime: start.toISOString() })
        .success
    ).toBe(false)
    expect(openSessionSchema.safeParse({ today: true, autoExpireMinutes: 0 }).success).toBe(false)
    expect(openSessionSchema.safeParse({ today: true, autoExpireMinutes: 10 }).success).toBe(true)
  })
})
