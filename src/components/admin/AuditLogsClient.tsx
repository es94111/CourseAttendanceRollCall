"use client"

import { useEffect, useState, useTransition } from "react"
import { Dialog } from "@/components/shared/Dialog"
import { usePreferences } from "@/components/shared/PreferencesProvider"
import {
  type AuditLogRow,
  auditChangeEntries,
  auditTargetEntries,
  eventLabel,
  formatAuditDescription,
  formatDateTime
} from "@/lib/audit-log-format"
import type { LocalizedText } from "@/lib/i18n"
import { localized } from "@/lib/i18n"

const EVENT_FILTER_OPTIONS: Array<{ value: string; label: LocalizedText }> = [
  { value: "session_opened", label: { zh: "開啟點名", en: "Start roll call" } },
  { value: "session_settings_update", label: { zh: "更新點名設定", en: "Roll-call settings" } },
  { value: "role_change", label: { zh: "角色變更", en: "Role change" } },
  { value: "export_attendance", label: { zh: "匯出", en: "Export" } },
  { value: "connection_access_update", label: { zh: "連線限制", en: "Connection rules" } },
  { value: "connection_access_block", label: { zh: "封鎖連線", en: "Blocked connection" } },
  { value: "allowed_email_domains_update", label: { zh: "登入網域", en: "Sign-in domains" } },
  { value: "manual_attendance_override", label: { zh: "手動補登", en: "Manual attendance" } },
  { value: "leave_record_add", label: { zh: "請假", en: "Leave" } },
  { value: "void_session", label: { zh: "作廢", en: "Void" } },
  { value: "delete_student_data", label: { zh: "刪除個資", en: "Delete personal data" } },
  { value: "delete_user", label: { zh: "刪除使用者", en: "Delete user" } },
  { value: "session_reopened", label: { zh: "重新開啟點名", en: "Reopen roll call" } },
  { value: "session_closed", label: { zh: "關閉點名", en: "Close roll call" } },
  { value: "session_expired", label: { zh: "點名逾時", en: "Roll call expired" } },
  { value: "course_create", label: { zh: "建立課程", en: "Create course" } },
  { value: "course_update", label: { zh: "更新課程", en: "Update course" } },
  { value: "course_archive", label: { zh: "封存課程", en: "Archive course" } },
  { value: "course_delete", label: { zh: "刪除課程", en: "Delete course" } },
  { value: "student_create", label: { zh: "建立學生", en: "Create student" } },
  { value: "student_delete", label: { zh: "刪除學生", en: "Delete student" } },
  { value: "student_import", label: { zh: "匯入學生", en: "Import students" } },
  { value: "student_update", label: { zh: "更新學生", en: "Update student" } },
  { value: "student_email_bind", label: { zh: "綁定學生 Email", en: "Link student email" } },
  { value: "student_email_unbind", label: { zh: "解除學生綁定", en: "Unlink student email" } },
  { value: "enrollment_add", label: { zh: "加入課程學生", en: "Add to course" } },
  { value: "enrollment_remove", label: { zh: "移除課程學生", en: "Remove from course" } },
  { value: "auth_login", label: { zh: "登入", en: "Sign-in" } },
  { value: "auth_logout", label: { zh: "登出", en: "Sign-out" } },
  { value: "audit_log_view", label: { zh: "檢視稽核紀錄", en: "View audit logs" } },
  { value: "error_log_view", label: { zh: "檢視錯誤紀錄", en: "View error logs" } },
  { value: "ragic_sync", label: { zh: "Ragic 同步成功", en: "Ragic sync succeeded" } },
  { value: "ragic_sync_failed", label: { zh: "Ragic 同步失敗", en: "Ragic sync failed" } },
  { value: "ragic_manual_resync", label: { zh: "手動重新同步 Ragic", en: "Manual Ragic resync" } },
  { value: "log_retention_cleanup", label: { zh: "到期紀錄清理", en: "Expired log cleanup" } }
]

export function AuditLogsClient({
  initialLogs,
  initialTotal
}: {
  initialLogs: AuditLogRow[]
  initialTotal: number
}) {
  const { locale, t, apiErrorMessage } = usePreferences()
  const [logs, setLogs] = useState(initialLogs)
  const [total, setTotal] = useState(initialTotal)
  const [page, setPage] = useState(1)
  const [eventType, setEventType] = useState("")
  const [actorEmail, setActorEmail] = useState("")
  const [startDate, setStartDate] = useState("")
  const [endDate, setEndDate] = useState("")
  const [selectedLog, setSelectedLog] = useState<AuditLogRow | null>(null)
  const [error, setError] = useState("")
  const [isPending, startTransition] = useTransition()
  const pageSize = 50

  async function load(nextPage = page) {
    setError("")
    const params = new URLSearchParams({ page: String(nextPage), pageSize: String(pageSize) })
    if (eventType) params.set("eventType", eventType)
    if (actorEmail) params.set("actorEmail", actorEmail)
    if (startDate) params.set("startDate", startDate)
    if (endDate) params.set("endDate", endDate)
    const response = await fetch(`/api/audit-logs?${params.toString()}`)
    const body = await response.json().catch(() => ({}))
    if (!response.ok) {
      setError(apiErrorMessage(body, "查詢稽核日誌失敗", "Failed to load audit logs"))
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
  }, [actorEmail])

  const maxPage = Math.max(1, Math.ceil(total / pageSize))
  const selectedChanges = selectedLog ? auditChangeEntries(selectedLog, locale) : []
  const noReason = t("未填寫原因", "No reason given")

  return (
    <>
      <section className="panel toolbar">
        <select
          aria-label={t("事件類型", "Event type")}
          value={eventType}
          onChange={(event) => setEventType(event.target.value)}
        >
          <option value="">{t("全部事件", "All events")}</option>
          {EVENT_FILTER_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {localized(option.label, locale)}
            </option>
          ))}
        </select>
        <input
          placeholder={t("操作者 Email", "Actor email")}
          aria-label={t("操作者 Email", "Actor email")}
          value={actorEmail}
          onChange={(event) => setActorEmail(event.target.value)}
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
              <th>{t("事件", "Event")}</th>
              <th>{t("操作者", "Actor")}</th>
              <th>{t("摘要", "Summary")}</th>
              <th>{t("原因", "Reason")}</th>
              <th>{t("時間", "Time")}</th>
              <th>{t("操作", "Actions")}</th>
            </tr>
          </thead>
          <tbody>
            {logs.map((log) => (
              <tr key={log.id}>
                <td>
                  <span className="badge">{eventLabel(log.eventType, locale)}</span>
                </td>
                <td>{log.actorEmail}</td>
                <td className="audit-log-summary">{formatAuditDescription(log, locale)}</td>
                <td>{log.reason ?? noReason}</td>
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
        title={t("稽核日誌詳情", "Audit log details")}
        open={selectedLog !== null}
        onClose={() => setSelectedLog(null)}
      >
        {selectedLog && (
          <div className="detail-grid">
            <div className="detail-wide audit-detail-summary">
              <span>{t("變更摘要", "Summary")}</span>
              <strong>{formatAuditDescription(selectedLog, locale)}</strong>
            </div>
            <div>
              <span>{t("事件", "Event")}</span>
              <strong>{eventLabel(selectedLog.eventType, locale)}</strong>
            </div>
            <div>
              <span>{t("操作者", "Actor")}</span>
              <strong>{selectedLog.actorEmail}</strong>
            </div>
            <div>
              <span>{t("時間", "Time")}</span>
              <strong>{formatDateTime(selectedLog.createdAt)}</strong>
            </div>
            <div>
              <span>{t("原因", "Reason")}</span>
              <strong>{selectedLog.reason ?? noReason}</strong>
            </div>
            <div className="detail-wide">
              <span>{t("對象", "Target")}</span>
              <table className="audit-detail-table">
                <tbody>
                  {auditTargetEntries(selectedLog, locale).map(([label, value]) => (
                    <tr key={label}>
                      <th>{label}</th>
                      <td className={label.endsWith("ID") ? "audit-identifier" : undefined}>
                        {value}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {selectedChanges.length > 0 && (
              <div className="detail-wide">
                <span>{t("變更內容", "Changes")}</span>
                <table className="audit-detail-table">
                  <thead>
                    <tr>
                      <th>{t("欄位", "Field")}</th>
                      <th>{t("變更前", "Before")}</th>
                      <th>{t("變更後", "After")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedChanges.map((change) => (
                      <tr key={change.key}>
                        <th>{change.label}</th>
                        <td>{change.oldValue}</td>
                        <td>
                          <strong>{change.newValue}</strong>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </Dialog>
    </>
  )
}
