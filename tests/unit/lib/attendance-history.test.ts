import { describe, expect, it } from "vitest"
import {
  buildHistoryEntries,
  isPerfectAttendance,
  pickHistoryRecordTime,
  summarizeHistoryGroups
} from "@/lib/attendance-history"

describe("isPerfectAttendance", () => {
  it("is true when every record is on time", () => {
    expect(isPerfectAttendance(["on_time", "on_time", "on_time"])).toBe(true)
    expect(isPerfectAttendance(["on_time"])).toBe(true)
  })

  it("is false when any record is late, on leave, or absent", () => {
    expect(isPerfectAttendance(["on_time", "late"])).toBe(false)
    expect(isPerfectAttendance(["on_time", "leave"])).toBe(false)
    expect(isPerfectAttendance(["on_time", "absent"])).toBe(false)
    expect(isPerfectAttendance(["late"])).toBe(false)
  })

  it("is false for an empty history", () => {
    expect(isPerfectAttendance([])).toBe(false)
  })
})

describe("summarizeHistoryGroups", () => {
  it("sums totals across all status groups, beyond the display cap", () => {
    const summary = summarizeHistoryGroups([
      { status: "on_time", count: 120 },
      { status: "late", count: 1 }
    ])
    expect(summary.total).toBe(121)
    // 遲到紀錄即使落在顯示上限之外，也必須阻止全勤慶祝被誤觸發。
    expect(summary.isPerfect).toBe(false)
  })

  it("is perfect only when all counted records are on time", () => {
    expect(summarizeHistoryGroups([{ status: "on_time", count: 7 }])).toEqual({
      total: 7,
      isPerfect: true
    })
    expect(
      summarizeHistoryGroups([
        { status: "on_time", count: 7 },
        { status: "leave", count: 2 }
      ]).isPerfect
    ).toBe(false)
  })

  it("ignores zero-count groups and treats empty history as not perfect", () => {
    expect(
      summarizeHistoryGroups([
        { status: "on_time", count: 3 },
        { status: "absent", count: 0 }
      ])
    ).toEqual({ total: 3, isPerfect: true })
    expect(summarizeHistoryGroups([])).toEqual({ total: 0, isPerfect: false })
  })
})

describe("pickHistoryRecordTime", () => {
  const attendedAt = new Date("2026-01-05T09:02:00+08:00")
  const sessionStart = new Date("2026-01-05T09:00:00+08:00")
  const createdAt = new Date("2026-01-06T12:00:00+08:00")

  it("uses the actual check-in time for checked-in statuses", () => {
    expect(pickHistoryRecordTime({ status: "on_time", attendedAt, createdAt, sessionStart })).toBe(
      attendedAt
    )
    expect(pickHistoryRecordTime({ status: "late", attendedAt, createdAt, sessionStart })).toBe(
      attendedAt
    )
  })

  it("uses the session start for leave/absent even if a stale attendedAt remains", () => {
    // 請假／缺席紀錄可能殘留先前的簽到時間，顯示它會誤導學生，
    // 必須改顯示該場點名時間（與 checkin session API 的先例一致）。
    expect(pickHistoryRecordTime({ status: "leave", attendedAt, createdAt, sessionStart })).toBe(
      sessionStart
    )
    expect(pickHistoryRecordTime({ status: "absent", attendedAt, createdAt, sessionStart })).toBe(
      sessionStart
    )
  })

  it("falls back to createdAt when no session start is available", () => {
    expect(
      pickHistoryRecordTime({ status: "absent", attendedAt: null, createdAt, sessionStart: null })
    ).toBe(createdAt)
    expect(
      pickHistoryRecordTime({ status: "on_time", attendedAt: null, createdAt, sessionStart: null })
    ).toBe(createdAt)
  })

  it("returns null when the record carries no time information", () => {
    expect(
      pickHistoryRecordTime({
        status: "on_time",
        attendedAt: null,
        createdAt: null,
        sessionStart: null
      })
    ).toBeNull()
  })
})

describe("buildHistoryEntries", () => {
  it("sorts newest first and exposes only time and status", () => {
    const entries = buildHistoryEntries([
      {
        status: "on_time",
        attendedAt: new Date("2026-01-01T09:01:00+08:00"),
        createdAt: new Date("2026-01-01T09:01:00+08:00"),
        sessionStart: new Date("2026-01-01T09:00:00+08:00")
      },
      {
        status: "late",
        attendedAt: new Date("2026-01-08T09:12:00+08:00"),
        createdAt: new Date("2026-01-08T09:12:00+08:00"),
        sessionStart: new Date("2026-01-08T09:00:00+08:00")
      }
    ])
    expect(entries.map((entry) => entry.status)).toEqual(["late", "on_time"])
    for (const entry of entries) {
      expect(Object.keys(entry).sort()).toEqual(["status", "time"])
    }
  })

  it("ranks a fresh check-in into a reopened old session by its check-in time", () => {
    // 舊場次被重開後的新簽到：場次開始時間很舊，但簽到時間是最新，
    // 排序（以及其後的顯示上限）必須以簽到時間為準，該筆不可被漏掉。
    const entries = buildHistoryEntries([
      {
        status: "on_time",
        attendedAt: new Date("2026-01-02T09:01:00+08:00"),
        createdAt: new Date("2026-01-02T09:01:00+08:00"),
        sessionStart: new Date("2026-01-02T09:00:00+08:00")
      },
      {
        status: "on_time",
        attendedAt: new Date("2026-03-01T10:00:00+08:00"),
        createdAt: new Date("2026-03-01T10:00:00+08:00"),
        sessionStart: new Date("2025-12-01T09:00:00+08:00")
      }
    ])
    expect(entries[0]?.time).toEqual(new Date("2026-03-01T10:00:00+08:00"))
  })
})
