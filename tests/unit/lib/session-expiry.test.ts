import { describe, expect, it, vi } from "vitest"

const sessionDb = vi.hoisted(() => ({
  findUnique: vi.fn(),
  updateManyAndReturn: vi.fn()
}))
const finalize = vi.hoisted(() => vi.fn())
const bestEffort = vi.hoisted(() => vi.fn(async () => ({})))
vi.mock("@/lib/prisma", () => ({ prisma: { attendanceSession: sessionDb } }))
vi.mock("@/lib/ragic-sync", () => ({ safelyFinalizeSessionRagicSync: finalize }))
vi.mock("@/lib/audit", () => ({ writeAuditLogBestEffort: bestEffort }))

import { attendanceStatus, expireSessionIfNeeded } from "@/lib/session-expiry"

describe("attendanceStatus", () => {
  it("uses the official start time as the late threshold baseline", () => {
    const officialStartTime = new Date("2026-05-20T12:10:00+08:00")
    const attendedAt = new Date("2026-05-20T12:11:00+08:00")

    expect(attendanceStatus(attendedAt, officialStartTime, 20)).toBe("on_time")
  })

  it("marks attendance late after the official start time plus threshold", () => {
    const officialStartTime = new Date("2026-05-20T12:10:00+08:00")
    const attendedAt = new Date("2026-05-20T12:31:00+08:00")

    expect(attendanceStatus(attendedAt, officialStartTime, 20)).toBe("late")
  })

  it("marks check-ins before the official start time as on_time (FR-015)", () => {
    const officialStartTime = new Date("2026-05-20T12:10:00+08:00")
    const attendedAt = new Date("2026-05-20T11:55:00+08:00")

    expect(attendanceStatus(attendedAt, officialStartTime, 0)).toBe("on_time")
  })

  it("judges against the official start time even when the session opened earlier (F-1)", () => {
    // Session opened 10 minutes before the official class start; a check-in
    // after the threshold (measured from officialStartTime) must still be late.
    const officialStartTime = new Date("2026-05-20T12:10:00+08:00")
    const attendedAt = new Date("2026-05-20T12:35:00+08:00")

    expect(attendanceStatus(attendedAt, officialStartTime, 20)).toBe("late")
  })
})

describe("expireSessionIfNeeded", () => {
  it("keeps a session that was closed while its expiry was being evaluated", async () => {
    const snapshot = {
      status: "active",
      autoExpireMinutes: 5,
      createdAt: new Date(Date.now() - 10 * 60_000)
    }
    sessionDb.findUnique.mockResolvedValueOnce(snapshot).mockResolvedValueOnce({
      ...snapshot,
      status: "closed"
    })
    sessionDb.updateManyAndReturn.mockResolvedValue([])

    expect(await expireSessionIfNeeded("session-1")).toMatchObject({ status: "closed" })
    expect(finalize).not.toHaveBeenCalled()
  })

  it("writes a session_expired audit after a successful expiry transition", async () => {
    bestEffort.mockClear()
    const snapshot = {
      id: "session-2",
      courseId: "course-1",
      status: "active",
      autoExpireMinutes: 5,
      createdAt: new Date(Date.now() - 10 * 60_000)
    }
    sessionDb.findUnique.mockResolvedValueOnce(snapshot)
    sessionDb.updateManyAndReturn.mockResolvedValue([{ ...snapshot, status: "expired" }])

    expect(await expireSessionIfNeeded("session-2")).toMatchObject({ status: "expired" })
    expect(bestEffort).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "session_expired",
        actorEmail: "system:session-expiry",
        target: { sessionId: "session-2", courseId: "course-1" }
      })
    )
  })
})
