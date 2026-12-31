"use client"
import { useEffect, useState } from "react"
import { usePreferences } from "@/components/shared/PreferencesProvider"
import { attendanceStatus } from "@/lib/attendance-status"
import type { Presets } from "@/lib/quick-rollcall"
import { rollCallSummary, tallyRollCall } from "@/lib/rollcall-summary"
import { attendanceStatusLabel } from "@/lib/status-label"
import { todayCourseStart } from "@/lib/time"
import type { AttendanceStatus } from "@/types"

// 測試點名只操作這個元件的狀態，不拿正式課程 ID，也不發送任何請求。
export function TestRollCall({
  config,
  minutes,
  onLock
}: {
  config: Presets
  minutes: number
  onLock: (locked: boolean) => void
}) {
  const { t, locale } = usePreferences()
  const [until, setUntil] = useState(0)
  const [now, setNow] = useState(0)
  const [clock, setClock] = useState(config.startTime)
  const [roster, setRoster] = useState<(AttendanceStatus | null)[]>([null, null, null])
  const live = until > now
  const counts = tallyRollCall(
    roster.flatMap((status) => (status ? [{ status }] : [])),
    roster.length
  )
  const { present, remaining, percent } = rollCallSummary(counts)
  const seconds = Math.ceil((until - now) / 1000)
  useEffect(() => {
    if (!live) return
    const timer = window.setInterval(() => setNow(Date.now()), 500)
    return () => window.clearInterval(timer)
  }, [live])
  useEffect(() => {
    onLock(live)
  }, [live, onLock])
  return (
    <>
      {live ? (
        <div className="roll-actions">
          <strong>
            {t("點名中", "Open")} {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
          </strong>
          <button className="btn secondary" type="button" onClick={() => setUntil(0)}>
            {t("結束測試", "End test")}
          </button>
        </div>
      ) : (
        <button
          className="btn"
          type="button"
          onClick={() => {
            const time = Date.now()
            setUntil(time + minutes * 60000)
            setNow(time)
            setClock(config.startTime)
            setRoster([null, null, null])
          }}
        >
          {t("開始測試點名", "Start a test")}
        </button>
      )}
      {live && (
        <form
          className="roll-actions"
          onSubmit={(e) => {
            e.preventDefault()
            const index = roster.indexOf(null)
            if (Date.now() >= until || index === -1 || !clock) return
            const time = clock.length === 5 ? `${clock}:00` : clock
            const status = attendanceStatus(
              new Date(`2000-01-01T${time}+08:00`),
              todayCourseStart(config.startTime, new Date("2000-01-01T00:00:00+08:00")),
              config.lateThresholdMinutes
            )
            setRoster(roster.map((s, i) => (i === index ? status : s)))
          }}
        >
          <label>
            {t("簽到時間", "Check-in time")}
            <input
              type="time"
              step={1}
              required
              value={clock}
              onChange={(e) => setClock(e.target.value)}
            />
          </label>
          <button className="btn secondary" disabled={!roster.includes(null)} type="submit">
            {t("模擬簽到", "Simulate check-in")}
          </button>
        </form>
      )}
      {now > 0 && (
        <>
          <p>
            <strong>
              {t("實到", "Present")} {present} / 3 · {percent}%
            </strong>
          </p>
          <div className="roll-legend">
            <span>
              {t("準時", "On time")} {counts.onTimeCount}
            </span>
            <span>
              {t("遲到", "Late")} {counts.lateCount}
            </span>
            <span>
              {t("請假", "Excused")} {counts.leaveCount}
            </span>
            <span>
              {t("缺席", "Absent")} {counts.absentCount}
            </span>
            <span>
              {t("未簽到", "Pending")} {remaining}
            </span>
          </div>
          {roster.map((status, i) => {
            const name = t(`測試生 ${i + 1}`, `Test student ${i + 1}`)
            return (
              <label key={name} className="roll-row">
                {name}
                <select
                  value={status ?? ""}
                  onChange={(e) => {
                    const value = e.target.value as AttendanceStatus | ""
                    setRoster(roster.map((s, j) => (i === j ? value || null : s)))
                  }}
                >
                  <option value="">{t("未簽到", "Pending")}</option>
                  {(["on_time", "late", "leave", "absent"] as const).map((s) => (
                    <option key={s} value={s}>
                      {attendanceStatusLabel(s, locale)}
                    </option>
                  ))}
                </select>
              </label>
            )
          })}
        </>
      )}
    </>
  )
}
