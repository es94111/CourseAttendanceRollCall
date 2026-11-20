"use client"

import { useEffect, useState, useTransition } from "react"
import { Dialog } from "@/components/shared/Dialog"
import { usePreferences } from "@/components/shared/PreferencesProvider"
import { localizeServerMessage } from "@/lib/api-error-messages"
import { ERROR_CODE_META, errorCodeLabel } from "@/lib/error-codes"
import { type Locale, type LocalizedText, localized } from "@/lib/i18n"

export interface ErrorLogRow {
  id: string
  code: string
  severity: string
  httpStatus: number
  message: string
  path: string | null
  method: string | null
  courseName: string | null
  sessionLabel: string | null
  sessionLabelEn?: string | null
  studentDisplay: string | null
  studentDisplayEn?: string | null
  studentId: string | null
  userEmail: string | null
  ipAddress: string | null
  ipCountry: string | null
  userAgent: string | null
  context: unknown
  createdAt: string
}

const SEVERITY_LABELS: Record<string, LocalizedText> = {
  info: { zh: "資訊", en: "Info" },
  warning: { zh: "警告", en: "Warning" },
  error: { zh: "錯誤", en: "Error" },
  critical: { zh: "嚴重", en: "Critical" }
}

function severityLabel(severity: string, locale: Locale) {
  const label = SEVERITY_LABELS[severity]
  return label ? localized(label, locale) : severity
}

function sessionLabelFor(log: ErrorLogRow, locale: Locale) {
  return locale === "en" ? (log.sessionLabelEn ?? log.sessionLabel) : log.sessionLabel
}

function studentDisplayFor(log: ErrorLogRow, locale: Locale) {
  return locale === "en" ? (log.studentDisplayEn ?? log.studentDisplay) : log.studentDisplay
}

function messageFor(log: ErrorLogRow, locale: Locale) {
  return localizeServerMessage(log.message, locale, { zh: log.message, en: log.message })
}

function severityBadgeClass(severity: string) {
  if (severity === "critical") return "critical"
  if (severity === "error") return "danger"
  if (severity === "warning") return "warning"
  return "info"
}

function formatDateTime(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const parts = new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  }).formatToParts(date)
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value ?? ""
  return `${part("year")}/${part("month")}/${part("day")} ${part("hour")}:${part("minute")}:${part("second")}`
}

function describeTarget(log: ErrorLogRow, locale: Locale) {
  const parts: string[] = []
  const sessionLabel = sessionLabelFor(log, locale)
  const studentDisplay = studentDisplayFor(log, locale)
  if (log.courseName) parts.push(log.courseName)
  if (sessionLabel) parts.push(sessionLabel)
  if (studentDisplay) parts.push(studentDisplay)
  return parts.length > 0 ? parts.join(" · ") : "—"
}

export function ErrorLogsClient({
  initialLogs,
  initialTotal
}: {
  initialLogs: ErrorLogRow[]
  initialTotal: number
}) {
  const { locale, t, apiErrorMessage } = usePreferences()
  const [logs, setLogs] = useState(initialLogs)
  const [total, setTotal] = useState(initialTotal)
  const [page, setPage] = useState(1)
  const [code, setCode] = useState("")
  const [severity, setSeverity] = useState("")
  const [userEmail, setUserEmail] = useState("")
  const [search, setSearch] = useState("")
  const [startDate, setStartDate] = useState("")
  const [endDate, setEndDate] = useState("")
  const [selectedLog, setSelectedLog] = useState<ErrorLogRow | null>(null)
  const [error, setError] = useState("")
  const [isPending, startTransition] = useTransition()
  const pageSize = 50

  async function load(nextPage = page) {
    setError("")
    const params = new URLSearchParams({ page: String(nextPage), pageSize: String(pageSize) })
    if (code) params.set("code", code)
    if (severity) params.set("severity", severity)
    if (userEmail) params.set("userEmail", userEmail)
    if (search) params.set("search", search)
    if (startDate) params.set("startDate", startDate)
    if (endDate) params.set("endDate", endDate)
    const response = await fetch(`/api/error-logs?${params.toString()}`)
    const body = await response.json().catch(() => ({}))
    if (!response.ok) {
      setError(apiErrorMessage(body, "查詢錯誤紀錄失敗", "Failed to load error logs"))
      return
    }
    startTransition(() => {
      setLogs(body.logs ?? [])
      setTotal(body.total ?? 0)
      setPage(nextPage)
    })
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: load 為閉包，僅應在篩選條件變動時重新載入
  useEffect(() => {
    const handle = window.setTimeout(() => {
      void load(1)
    }, 400)
    return () => window.clearTimeout(handle)
  }, [userEmail, search])

  const maxPage = Math.max(1, Math.ceil(total / pageSize))

  return (
    <>
      <section className="panel toolbar">
        <select
          aria-label={t("嚴重性", "Severity")}
          value={severity}
          onChange={(event) => setSeverity(event.target.value)}
        >
          <option value="">{t("全部嚴重性", "All severities")}</option>
          {["critical", "error", "warning", "info"].map((value) => (
            <option key={value} value={value}>
              {severityLabel(value, locale)}
            </option>
          ))}
        </select>
        <select
          aria-label={t("錯誤代碼", "Error code")}
          value={code}
          onChange={(event) => setCode(event.target.value)}
        >
          <option value="">{t("全部代碼", "All codes")}</option>
          {Object.keys(ERROR_CODE_META).map((value) => (
            <option key={value} value={value}>
              {t(
                `${value}（${errorCodeLabel(value, locale)}）`,
                `${value} (${errorCodeLabel(value, locale)})`
              )}
            </option>
          ))}
        </select>
        <input
          placeholder={t("使用者 Email", "User email")}
          aria-label={t("使用者 Email", "User email")}
          value={userEmail}
          onChange={(event) => setUserEmail(event.target.value)}
        />
        <input
          placeholder={t("搜尋錯誤訊息", "Search error messages")}
          aria-label={t("搜尋錯誤訊息", "Search error messages")}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <input
          type="date"
          aria-label={t("開始日期", "Start date")}
          value={startDate}
          onChange={(event) => setStartDate(event.target.value)}
        />
        <input
          type="date"
          aria-label={t("結束日期", "End date")}
          value={endDate}
          onChange={(event) => setEndDate(event.target.value)}
        />
        <button
          className="btn secondary"
          type="button"
          disabled={isPending}
          onClick={() => load(1)}
        >
          {t("查詢", "Search")}
        </button>
      </section>
      {error && <p style={{ color: "var(--color-error-text)" }}>{error}</p>}
      <div className="table-scroll audit-log-table">
        <table>
          <thead>
            <tr>
              <th>{t("嚴重性", "Severity")}</th>
              <th>{t("代碼", "Code")}</th>
              <th>{t("錯誤訊息", "Error message")}</th>
              <th>{t("情境", "Context")}</th>
              <th>{t("使用者", "User")}</th>
              <th>{t("時間", "Time")}</th>
              <th>{t("操作", "Actions")}</th>
            </tr>
          </thead>
          <tbody>
            {logs.map((log) => (
              <tr key={log.id}>
                <td>
                  <span className={`badge ${severityBadgeClass(log.severity)}`}>
                    {severityLabel(log.severity, locale)}
                  </span>
                </td>
                <td>
                  <code className="code-chip">{log.code}</code>
                </td>
                <td className="audit-log-summary">{messageFor(log, locale)}</td>
                <td>{describeTarget(log, locale)}</td>
                <td>{log.userEmail ?? "—"}</td>
                <td>{formatDateTime(log.createdAt)}</td>
                <td>
                  <button
                    className="btn secondary"
                    type="button"
                    onClick={() => setSelectedLog(log)}
                  >
                    {t("詳情", "Details")}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="toolbar">
        <button
          className="btn secondary"
          type="button"
          disabled={page <= 1 || isPending}
          onClick={() => load(page - 1)}
        >
          {t("上一頁", "Previous")}
        </button>
        <span>
          {t(
            `第 ${page} / ${maxPage} 頁，共 ${total} 筆`,
            `Page ${page} of ${maxPage}, ${total} records`
          )}
        </span>
        <button
          className="btn secondary"
          type="button"
          disabled={page >= maxPage || isPending}
          onClick={() => load(page + 1)}
        >
          {t("下一頁", "Next")}
        </button>
      </div>
      <Dialog
        title={t("錯誤紀錄詳情", "Error log details")}
        open={selectedLog !== null}
        onClose={() => setSelectedLog(null)}
      >
        {selectedLog && (
          <div className="detail-grid">
            <div className="detail-wide audit-detail-summary">
              <span>
                {t("錯誤訊息（學生畫面看到的說明）", "Error message (as shown to the student)")}
              </span>
              <strong>{messageFor(selectedLog, locale)}</strong>
            </div>
            <div>
              <span>{t("錯誤代碼", "Error code")}</span>
              <strong>
                <code className="code-chip">{selectedLog.code}</code>
                {t(
                  `（${errorCodeLabel(selectedLog.code, locale)}）`,
                  ` (${errorCodeLabel(selectedLog.code, locale)})`
                )}
              </strong>
            </div>
            <div>
              <span>{t("嚴重性", "Severity")}</span>
              <strong>{severityLabel(selectedLog.severity, locale)}</strong>
            </div>
            <div>
              <span>{t("HTTP 狀態碼", "HTTP status")}</span>
              <strong>{selectedLog.httpStatus}</strong>
            </div>
            <div>
              <span>{t("發生時間", "Occurred at")}</span>
              <strong>{formatDateTime(selectedLog.createdAt)}</strong>
            </div>
            <div>
              <span>{t("路徑", "Path")}</span>
              <strong>
                {selectedLog.method ? `${selectedLog.method} ` : ""}
                {selectedLog.path ?? "—"}
              </strong>
            </div>
            <div>
              <span>{t("使用者 Email", "User email")}</span>
              <strong>{selectedLog.userEmail ?? "—"}</strong>
            </div>
            <div>
              <span>IP</span>
              <strong>
                {selectedLog.ipAddress ?? "—"}
                {selectedLog.ipCountry
                  ? t(`（${selectedLog.ipCountry}）`, ` (${selectedLog.ipCountry})`)
                  : ""}
              </strong>
            </div>
            <div className="detail-wide">
              <span>{t("情境", "Context")}</span>
              <table className="audit-detail-table">
                <tbody>
                  {selectedLog.courseName && (
                    <tr>
                      <th>{t("課程", "Course")}</th>
                      <td>{selectedLog.courseName}</td>
                    </tr>
                  )}
                  {selectedLog.sessionLabel && (
                    <tr>
                      <th>{t("點名場次", "Roll call")}</th>
                      <td>{sessionLabelFor(selectedLog, locale)}</td>
                    </tr>
                  )}
                  {selectedLog.studentDisplay ? (
                    <tr>
                      <th>{t("學生", "Student")}</th>
                      <td>{studentDisplayFor(selectedLog, locale)}</td>
                    </tr>
                  ) : (
                    selectedLog.studentId && (
                      <tr>
                        <th>{t("學生 ID", "Student record ID")}</th>
                        <td className="audit-identifier">{selectedLog.studentId}</td>
                      </tr>
                    )
                  )}
                  <tr>
                    <th>User Agent</th>
                    <td>{selectedLog.userAgent ?? "—"}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            {selectedLog.context != null && (
              <div className="detail-wide">
                <span>{t("補充資訊", "Additional details")}</span>
                <pre>{JSON.stringify(selectedLog.context, null, 2)}</pre>
              </div>
            )}
          </div>
        )}
      </Dialog>
    </>
  )
}
