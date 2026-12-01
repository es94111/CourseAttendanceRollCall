"use client"

import { useRouter } from "next/navigation"
import { useEffect, useMemo, useState, useTransition } from "react"

import { Dialog } from "@/components/shared/Dialog"
import { usePreferences } from "@/components/shared/PreferencesProvider"
import { useToast } from "@/components/shared/ToastProvider"
import { formatDateTimeForLocale, type LocalizedText, localized } from "@/lib/i18n"
import { formatIpLocation } from "@/lib/ip-format"
import { attendanceStatusLabel, isCheckedInAttendanceStatus } from "@/lib/status-label"

const leaveReasonOptions: LocalizedText[] = [
  { zh: "病假", en: "Sick leave" },
  { zh: "事假", en: "Personal leave" },
  { zh: "公假", en: "Official leave" },
  { zh: "喪假", en: "Bereavement leave" },
  { zh: "家庭因素", en: "Family reasons" },
  { zh: "交通延誤", en: "Transport delay" }
]
const overrideReasonOptions: LocalizedText[] = [
  { zh: "學生補簽", en: "Late sign-in by student" },
  { zh: "點名誤判", en: "Roll-call misjudgment" },
  { zh: "教師確認出席", en: "Attendance confirmed by teacher" },
  { zh: "學生請假補登", en: "Leave added afterwards" },
  { zh: "操作錯誤修正", en: "Correcting an operator error" },
  { zh: "特殊情況調整", en: "Special-case adjustment" }
]
const ATTENDANCE_STATUSES = ["on_time", "late", "leave", "absent"] as const

interface StudentRow {
  id: string
  studentCode: string | null
  name: string
}

interface AttendanceRow {
  id: string
  studentId: string
  status: string
  attendedAt: string | null
  ipAddress: string | null
  ipCountry: string | null
  ipCountryName: string | null
  userAgent: string | null
}

export function AttendanceTable({
  sessionId,
  records,
  students,
  isSessionActive,
  canOverride = true
}: {
  sessionId: string
  records: AttendanceRow[]
  students: StudentRow[]
  isSessionActive: boolean
  canOverride?: boolean
}) {
  const router = useRouter()
  const { locale, t, apiErrorMessage } = usePreferences()
  const { showToast } = useToast()
  const [error, setError] = useState("")
  const [rows, setRows] = useState(records)
  const [prevRecords, setPrevRecords] = useState(records)
  if (prevRecords !== records) {
    setPrevRecords(records)
    setRows(records)
  }
  const [overrideTarget, setOverrideTarget] = useState<{
    student: StudentRow
    status: string
  } | null>(null)
  const [leaveTarget, setLeaveTarget] = useState<StudentRow | null>(null)
  const [reason, setReason] = useState("")
  const [isPending, startTransition] = useTransition()
  const recordByStudent = useMemo(
    () => new Map(rows.map((record) => [record.studentId, record])),
    [rows]
  )

  async function refreshRecords() {
    const response = await fetch(`/api/sessions/${sessionId}`)
    if (!response.ok) return
    const body = await response.json().catch(() => ({}))
    const nextRows = (body.records ?? []).map(
      (record: AttendanceRow & { attendedAt?: string | null }) => ({
        id: record.id,
        studentId: record.studentId,
        status: record.status,
        attendedAt:
          isCheckedInAttendanceStatus(record.status) && record.attendedAt
            ? record.attendedAt
            : null,
        ipAddress: record.ipAddress,
        ipCountry: record.ipCountry,
        ipCountryName: record.ipCountryName,
        userAgent: record.userAgent
      })
    )
    setRows(nextRows)
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshRecords 為閉包，重建 EventSource 會造成連線不斷重置
  useEffect(() => {
    if (!isSessionActive) return
    const source = new EventSource(`/api/sessions/${sessionId}/stream`)
    source.addEventListener("attendance_count", () => {
      void refreshRecords()
    })
    source.addEventListener("session_status_changed", () => {
      source.close()
      void refreshRecords()
    })
    const interval = window.setInterval(() => {
      void refreshRecords()
    }, 10000)
    return () => {
      source.close()
      window.clearInterval(interval)
    }
  }, [isSessionActive, sessionId])

  async function override() {
    if (!overrideTarget) return
    const { student, status } = overrideTarget
    const trimmedReason = reason.trim()
    if (!trimmedReason) return
    setError("")
    const existing = recordByStudent.get(student.id)
    const response = await fetch(
      `/api/attendance/${existing?.id ?? `manual-${sessionId}-${student.id}`}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId,
          studentId: student.id,
          status,
          reason: trimmedReason
        })
      }
    )
    const body = await response.json().catch(() => ({}))
    if (!response.ok) {
      setError(apiErrorMessage(body, "出席狀態更新失敗", "Failed to update attendance"))
      return
    }
    setOverrideTarget(null)
    setReason("")
    await refreshRecords()
    showToast(t("出席狀態已更新", "Attendance updated"), "success")
    startTransition(() => router.refresh())
  }

  async function addLeave() {
    if (!leaveTarget) return
    const trimmedReason = reason.trim()
    if (!trimmedReason) return
    setError("")
    const response = await fetch("/api/leave", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId, studentId: leaveTarget.id, reason: trimmedReason })
    })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) {
      setError(apiErrorMessage(body, "新增請假失敗", "Failed to add the leave record"))
      return
    }
    setLeaveTarget(null)
    setReason("")
    await refreshRecords()
    showToast(t("請假記錄已新增", "Leave record added"), "success")
    startTransition(() => router.refresh())
  }

  return (
    <div>
      {error && <p style={{ color: "var(--color-error-text)" }}>{error}</p>}
      <table>
        <thead>
          <tr>
            <th>{t("學號", "Student ID")}</th>
            <th>{t("學生", "Student")}</th>
            <th>{t("狀態", "Status")}</th>
            <th>{t("時間", "Time")}</th>
            <th>IP</th>
            <th>{t("IP 國家", "IP country")}</th>
            <th>{t("裝置", "Device")}</th>
            <th>{t("操作", "Actions")}</th>
          </tr>
        </thead>
        <tbody>
          {students.map((student) => {
            const record = recordByStudent.get(student.id)
            return (
              <tr key={student.id}>
                <td>{student.studentCode ?? "-"}</td>
                <td>{student.name}</td>
                <td>
                  <span className={`badge ${record?.status ?? "absent"}`}>
                    {attendanceStatusLabel(record?.status ?? "absent", locale)}
                  </span>
                </td>
                <td>{formatDateTimeForLocale(record?.attendedAt, locale) ?? "-"}</td>
                <td>{record?.ipAddress ?? "-"}</td>
                <td>{formatIpLocation(record?.ipCountry, record?.ipCountryName) || "-"}</td>
                <td>{record?.userAgent ?? "-"}</td>
                <td>
                  {canOverride ? (
                    <div className="toolbar">
                      <select
                        disabled={isPending}
                        value={record?.status ?? "absent"}
                        onChange={(event) => {
                          setReason("")
                          setOverrideTarget({ student, status: event.target.value })
                        }}
                      >
                        {ATTENDANCE_STATUSES.map((status) => (
                          <option key={status} value={status}>
                            {attendanceStatusLabel(status, locale)}
                          </option>
                        ))}
                      </select>
                      <button
                        className="btn secondary"
                        type="button"
                        disabled={isPending}
                        onClick={() => {
                          setReason("")
                          setLeaveTarget(student)
                        }}
                      >
                        {t("新增請假", "Add leave")}
                      </button>
                    </div>
                  ) : (
                    <span className="text-muted">{t("僅供檢視", "View only")}</span>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <Dialog
        title={t("覆寫出席狀態", "Override attendance")}
        open={overrideTarget !== null}
        onClose={() => setOverrideTarget(null)}
      >
        <p>
          {t(
            `將 ${overrideTarget?.student.name ?? ""} 改為「${attendanceStatusLabel(overrideTarget?.status, locale)}」。請留下原因，方便稽核追蹤。`,
            `Change ${overrideTarget?.student.name ?? ""} to “${attendanceStatusLabel(overrideTarget?.status, locale)}”. Please leave a reason for the audit trail.`
          )}
        </p>
        <div className="toolbar" style={{ marginBottom: 12 }}>
          {overrideReasonOptions.map((option) => (
            <button
              key={option.zh}
              className="btn secondary"
              type="button"
              disabled={isPending}
              onClick={() => setReason(localized(option, locale))}
            >
              {localized(option, locale)}
            </button>
          ))}
        </div>
        <div className="field">
          <label htmlFor="override-reason">
            {t("原因，可自行修改或補充", "Reason (you can edit or add details)")}
          </label>
          <textarea
            id="override-reason"
            rows={4}
            value={reason}
            placeholder={t(
              "選擇上方常用原因，或直接輸入自訂原因",
              "Pick a common reason above or type your own"
            )}
            onChange={(event) => setReason(event.target.value)}
          />
        </div>
        <div className="toolbar dialog-actions">
          <button
            className="btn secondary"
            type="button"
            disabled={isPending}
            onClick={() => setOverrideTarget(null)}
          >
            {t("取消", "Cancel")}
          </button>
          <button
            className="btn"
            type="button"
            disabled={isPending || !reason.trim()}
            onClick={override}
          >
            {t("確認更新", "Update")}
          </button>
        </div>
      </Dialog>
      <Dialog
        title={t("新增請假記錄", "Add leave record")}
        open={leaveTarget !== null}
        onClose={() => setLeaveTarget(null)}
      >
        <p>
          {t(
            `為 ${leaveTarget?.name ?? ""} 新增請假記錄。`,
            `Add a leave record for ${leaveTarget?.name ?? ""}.`
          )}
        </p>
        <div className="toolbar" style={{ marginBottom: 12 }}>
          {leaveReasonOptions.map((option) => (
            <button
              key={option.zh}
              className="btn secondary"
              type="button"
              disabled={isPending}
              onClick={() => setReason(localized(option, locale))}
            >
              {localized(option, locale)}
            </button>
          ))}
        </div>
        <div className="field">
          <label htmlFor="leave-reason">
            {t("請假原因，可自行修改或補充", "Leave reason (you can edit or add details)")}
          </label>
          <textarea
            id="leave-reason"
            rows={4}
            value={reason}
            placeholder={t(
              "選擇上方常用原因，或直接輸入自訂原因",
              "Pick a common reason above or type your own"
            )}
            onChange={(event) => setReason(event.target.value)}
          />
        </div>
        <div className="toolbar dialog-actions">
          <button
            className="btn secondary"
            type="button"
            disabled={isPending}
            onClick={() => setLeaveTarget(null)}
          >
            {t("取消", "Cancel")}
          </button>
          <button
            className="btn"
            type="button"
            disabled={isPending || !reason.trim()}
            onClick={addLeave}
          >
            {t("新增", "Add")}
          </button>
        </div>
      </Dialog>
    </div>
  )
}
