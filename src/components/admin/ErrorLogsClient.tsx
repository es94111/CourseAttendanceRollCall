"use client"

import { useEffect, useState, useTransition } from "react"
import { Dialog } from "@/components/shared/Dialog"
import { ERROR_CODE_META, errorCodeLabel } from "@/lib/error-codes"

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
  studentDisplay: string | null
  studentId: string | null
  userEmail: string | null
  ipAddress: string | null
  ipCountry: string | null
  userAgent: string | null
  context: unknown
  createdAt: string
}

const SEVERITY_LABELS: Record<string, string> = {
  info: "資訊",
  warning: "警告",
  error: "錯誤",
  critical: "嚴重"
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

function describeTarget(log: ErrorLogRow) {
  const parts: string[] = []
  if (log.courseName) parts.push(log.courseName)
  if (log.sessionLabel) parts.push(log.sessionLabel)
  if (log.studentDisplay) parts.push(log.studentDisplay)
  return parts.length > 0 ? parts.join(" · ") : "—"
}

export function ErrorLogsClient({
  initialLogs,
  initialTotal
}: {
  initialLogs: ErrorLogRow[]
  initialTotal: number
}) {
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
      setError(body.error ?? "查詢錯誤紀錄失敗")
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
        <select value={severity} onChange={(event) => setSeverity(event.target.value)}>
          <option value="">全部嚴重性</option>
          <option value="critical">嚴重</option>
          <option value="error">錯誤</option>
          <option value="warning">警告</option>
          <option value="info">資訊</option>
        </select>
        <select value={code} onChange={(event) => setCode(event.target.value)}>
          <option value="">全部代碼</option>
          {Object.entries(ERROR_CODE_META).map(([value, meta]) => (
            <option key={value} value={value}>
              {value}（{meta.label}）
            </option>
          ))}
        </select>
        <input
          placeholder="使用者 Email"
          value={userEmail}
          onChange={(event) => setUserEmail(event.target.value)}
        />
        <input
          placeholder="搜尋錯誤訊息"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <input
          type="date"
          value={startDate}
          onChange={(event) => setStartDate(event.target.value)}
        />
        <input type="date" value={endDate} onChange={(event) => setEndDate(event.target.value)} />
        <button
          className="btn secondary"
          type="button"
          disabled={isPending}
          onClick={() => load(1)}
        >
          查詢
        </button>
      </section>
      {error && <p style={{ color: "#b42318" }}>{error}</p>}
      <div className="table-scroll audit-log-table">
        <table>
          <thead>
            <tr>
              <th>嚴重性</th>
              <th>代碼</th>
              <th>錯誤訊息</th>
              <th>情境</th>
              <th>使用者</th>
              <th>時間</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {logs.map((log) => (
              <tr key={log.id}>
                <td>
                  <span className={`badge ${severityBadgeClass(log.severity)}`}>
                    {SEVERITY_LABELS[log.severity] ?? log.severity}
                  </span>
                </td>
                <td>
                  <code className="code-chip">{log.code}</code>
                </td>
                <td className="audit-log-summary">{log.message}</td>
                <td>{describeTarget(log)}</td>
                <td>{log.userEmail ?? "—"}</td>
                <td>{formatDateTime(log.createdAt)}</td>
                <td>
                  <button
                    className="btn secondary"
                    type="button"
                    onClick={() => setSelectedLog(log)}
                  >
                    詳情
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
          上一頁
        </button>
        <span>
          第 {page} / {maxPage} 頁，共 {total} 筆
        </span>
        <button
          className="btn secondary"
          type="button"
          disabled={page >= maxPage || isPending}
          onClick={() => load(page + 1)}
        >
          下一頁
        </button>
      </div>
      <Dialog title="錯誤紀錄詳情" open={selectedLog !== null} onClose={() => setSelectedLog(null)}>
        {selectedLog && (
          <div className="detail-grid">
            <div className="detail-wide audit-detail-summary">
              <span>錯誤訊息（學生畫面看到的說明）</span>
              <strong>{selectedLog.message}</strong>
            </div>
            <div>
              <span>錯誤代碼</span>
              <strong>
                <code className="code-chip">{selectedLog.code}</code>（
                {errorCodeLabel(selectedLog.code)}）
              </strong>
            </div>
            <div>
              <span>嚴重性</span>
              <strong>{SEVERITY_LABELS[selectedLog.severity] ?? selectedLog.severity}</strong>
            </div>
            <div>
              <span>HTTP 狀態碼</span>
              <strong>{selectedLog.httpStatus}</strong>
            </div>
            <div>
              <span>發生時間</span>
              <strong>{formatDateTime(selectedLog.createdAt)}</strong>
            </div>
            <div>
              <span>路徑</span>
              <strong>
                {selectedLog.method ? `${selectedLog.method} ` : ""}
                {selectedLog.path ?? "—"}
              </strong>
            </div>
            <div>
              <span>使用者 Email</span>
              <strong>{selectedLog.userEmail ?? "—"}</strong>
            </div>
            <div>
              <span>IP</span>
              <strong>
                {selectedLog.ipAddress ?? "—"}
                {selectedLog.ipCountry ? `（${selectedLog.ipCountry}）` : ""}
              </strong>
            </div>
            <div className="detail-wide">
              <span>情境</span>
              <table className="audit-detail-table">
                <tbody>
                  {selectedLog.courseName && (
                    <tr>
                      <th>課程</th>
                      <td>{selectedLog.courseName}</td>
                    </tr>
                  )}
                  {selectedLog.sessionLabel && (
                    <tr>
                      <th>點名場次</th>
                      <td>{selectedLog.sessionLabel}</td>
                    </tr>
                  )}
                  {selectedLog.studentDisplay ? (
                    <tr>
                      <th>學生</th>
                      <td>{selectedLog.studentDisplay}</td>
                    </tr>
                  ) : (
                    selectedLog.studentId && (
                      <tr>
                        <th>學生 ID</th>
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
                <span>補充資訊</span>
                <pre>{JSON.stringify(selectedLog.context, null, 2)}</pre>
              </div>
            )}
          </div>
        )}
      </Dialog>
    </>
  )
}
