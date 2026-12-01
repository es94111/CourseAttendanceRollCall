"use client"

import { useEffect, useState, useTransition } from "react"
import { Dialog } from "@/components/shared/Dialog"
import { usePreferences } from "@/components/shared/PreferencesProvider"
import { attendanceStatusLabel } from "@/lib/status-label"

interface StatRow {
  studentId: string
  studentCode: string | null
  name: string
  onTimeCount: number
  lateCount: number
  leaveCount: number
  absentCount: number
  attendanceRate: number
}

export function StatisticsPanel({
  courseId,
  initialRows,
  initialTotalSessions,
  hasActiveSession,
  canExport = true
}: {
  courseId: string
  initialRows: StatRow[]
  initialTotalSessions: number
  hasActiveSession: boolean
  canExport?: boolean
}) {
  const { locale, t, apiErrorMessage } = usePreferences()
  const [rows, setRows] = useState(initialRows)
  const [totalSessions, setTotalSessions] = useState(initialTotalSessions)
  const [startDate, setStartDate] = useState("")
  const [endDate, setEndDate] = useState("")
  const [statusFilter, setStatusFilter] = useState("all")
  const [exportOpen, setExportOpen] = useState(false)
  const [error, setError] = useState("")
  const [isPending, startTransition] = useTransition()

  useEffect(() => {
    if (!hasActiveSession) return
    const source = new EventSource(`/api/courses/${courseId}/statistics/stream`)
    source.addEventListener("statistics_update", (event) => {
      const data = JSON.parse((event as MessageEvent).data)
      setRows(data.students ?? [])
      setTotalSessions(data.totalSessions ?? 0)
    })
    source.addEventListener("statistics_stream_closed", () => source.close())
    return () => source.close()
  }, [courseId, hasActiveSession])

  async function loadFiltered() {
    setError("")
    const params = new URLSearchParams()
    if (startDate) params.set("startDate", startDate)
    if (endDate) params.set("endDate", endDate)
    const response = await fetch(`/api/courses/${courseId}/statistics?${params.toString()}`)
    const body = await response.json().catch(() => ({}))
    if (!response.ok) {
      setError(apiErrorMessage(body, "讀取統計失敗", "Failed to load statistics"))
      return
    }
    startTransition(() => {
      setRows(body.students ?? [])
      setTotalSessions(body.totalSessions ?? 0)
    })
  }

  function openExportDialog() {
    setError("")
    setExportOpen(true)
  }

  function exportCsv() {
    const params = new URLSearchParams({ confirmed: "true" })
    if (startDate) params.set("startDate", startDate)
    if (endDate) params.set("endDate", endDate)
    window.location.href = `/api/courses/${courseId}/export?${params.toString()}`
    setExportOpen(false)
  }

  const filteredRows = rows.filter((row) => {
    if (statusFilter === "low") return row.attendanceRate < 80
    if (statusFilter === "absent") return row.absentCount > 0
    if (statusFilter === "late") return row.lateCount > 0
    return true
  })
  const averageRate = rows.length
    ? Math.round(rows.reduce((sum, row) => sum + row.attendanceRate, 0) / rows.length)
    : 0
  const lowAttendanceCount = rows.filter((row) => row.attendanceRate < 80).length
  const absentRiskCount = rows.filter((row) => row.absentCount >= 2).length

  return (
    <>
      <section className="panel">
        <div className="toolbar">
          <div className="field">
            <label htmlFor="stats-start-date">{t("開始日期", "Start date")}</label>
            <input
              id="stats-start-date"
              type="date"
              value={startDate}
              onChange={(event) => setStartDate(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="stats-end-date">{t("結束日期", "End date")}</label>
            <input
              id="stats-end-date"
              type="date"
              value={endDate}
              onChange={(event) => setEndDate(event.target.value)}
            />
          </div>
          <button
            className="btn secondary"
            type="button"
            disabled={isPending}
            onClick={loadFiltered}
          >
            {t("套用篩選", "Apply filter")}
          </button>
          <div className="field">
            <label htmlFor="stats-status-filter">{t("狀態篩選", "Status filter")}</label>
            <select
              id="stats-status-filter"
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value)}
            >
              <option value="all">{t("全部學生", "All students")}</option>
              <option value="low">{t("低出席率 (< 80%)", "Low attendance (< 80%)")}</option>
              <option value="absent">{t("有缺席", "With absences")}</option>
              <option value="late">{t("有遲到", "With late arrivals")}</option>
            </select>
          </div>
          {canExport && (
            <button className="btn" type="button" onClick={openExportDialog}>
              {t("匯出 CSV", "Export CSV")}
            </button>
          )}
        </div>
        <div className="stat-grid">
          <div className="stat-card">
            <span>{t("統計課次", "Sessions counted")}</span>
            <strong>{totalSessions}</strong>
          </div>
          <div className="stat-card">
            <span>{t("平均出席率", "Average attendance")}</span>
            <strong>{averageRate}%</strong>
          </div>
          <div className="stat-card">
            <span>{t("低出席率", "Low attendance")}</span>
            <strong>{lowAttendanceCount}</strong>
          </div>
          <div className="stat-card">
            <span>{t("缺席風險", "Absence risk")}</span>
            <strong>{absentRiskCount}</strong>
          </div>
        </div>
        {error && <p style={{ color: "var(--color-error-text)" }}>{error}</p>}
      </section>
      {filteredRows.length === 0 ? (
        <div className="empty-state">
          {t("目前篩選條件沒有統計資料", "No statistics match the current filters")}
        </div>
      ) : (
        <table>
          <thead>
            <tr>
              <th>{t("學號", "Student ID")}</th>
              <th>{t("姓名", "Name")}</th>
              <th>{attendanceStatusLabel("on_time", locale)}</th>
              <th>{attendanceStatusLabel("late", locale)}</th>
              <th>{attendanceStatusLabel("leave", locale)}</th>
              <th>{attendanceStatusLabel("absent", locale)}</th>
              <th>{t("出席率", "Attendance")}</th>
            </tr>
          </thead>
          <tbody>
            {filteredRows.map((row) => (
              <tr key={row.studentId}>
                <td>{row.studentCode ?? "-"}</td>
                <td>{row.name}</td>
                <td>{row.onTimeCount}</td>
                <td>{row.lateCount}</td>
                <td>{row.leaveCount}</td>
                <td>{row.absentCount}</td>
                <td>
                  <span className="badge">{row.attendanceRate}%</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Dialog
        title={t("確認匯出個資 CSV", "Confirm personal data CSV export")}
        open={exportOpen}
        onClose={() => setExportOpen(false)}
      >
        <p>
          {t(
            "匯出的 CSV 含學生姓名、學號與出席資料。請確認你只會用於授權的課務或稽核目的。",
            "The CSV contains student names, student IDs and attendance data. Use it only for authorized course or audit purposes."
          )}
        </p>
        <p>
          {t("匯出範圍：", "Export range: ")}
          {startDate || endDate
            ? t(
                `${startDate || "最早"} 至 ${endDate || "最新"}`,
                `${startDate || "earliest"} to ${endDate || "latest"}`
              )
            : t("全部時間", "All time")}
        </p>
        <div className="toolbar dialog-actions">
          <button className="btn secondary" type="button" onClick={() => setExportOpen(false)}>
            {t("取消", "Cancel")}
          </button>
          <button className="btn" type="button" onClick={exportCsv}>
            {t("確認匯出", "Export")}
          </button>
        </div>
      </Dialog>
    </>
  )
}
