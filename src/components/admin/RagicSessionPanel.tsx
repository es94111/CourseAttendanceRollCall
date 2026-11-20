"use client"

import { useCallback, useEffect, useState } from "react"
import { usePreferences } from "@/components/shared/PreferencesProvider"
import { useToast } from "@/components/shared/ToastProvider"
import { localizeServerMessage } from "@/lib/api-error-messages"
import type { Translate } from "@/lib/i18n"

type RetryState = "permanent" | "exhausted" | "retryable"

interface SyncFailure {
  id: string
  attempts: number
  retryState: RetryState
  lastError: string | null
  lastAttemptAt: string | null
  studentCode: string | null
  studentName: string | null
}

function retryStateLabel(t: Translate, state: RetryState, attempts: number, maxAttempts: number) {
  if (state === "permanent") return t("永久失敗", "Permanent failure")
  if (state === "exhausted") {
    return t(
      `已達重試上限（${attempts}/${maxAttempts}）`,
      `Retry limit reached (${attempts}/${maxAttempts})`
    )
  }
  return t(`可重試（${attempts}/${maxAttempts}）`, `Retryable (${attempts}/${maxAttempts})`)
}

interface RagicStatus {
  enabled: boolean
  configured: boolean
  reachable: boolean
  workerConfigured: boolean
  counts: { pending: number; syncing: number; success: number; failed: number }
  maxAttempts: number
  failures: SyncFailure[]
  lastSuccessfulSync: string | null
  capacity: { count: number; limit: number; warning: boolean; atCapacity: boolean } | null
  capacityError: string | null
}

export function RagicSessionPanel({
  sessionId,
  sessionStatus
}: {
  sessionId: string
  sessionStatus: string
}) {
  const { showToast } = useToast()
  const { locale, t, apiErrorMessage } = usePreferences()
  const [status, setStatus] = useState<RagicStatus | null>(null)
  const [error, setError] = useState("")
  const [isPending, setIsPending] = useState(false)

  const load = useCallback(
    async (forceCapacity = false) => {
      const response = await fetch(
        `/api/admin/ragic/status?sessionId=${encodeURIComponent(sessionId)}${
          forceCapacity ? "&refresh=true" : ""
        }`
      )
      const body = await response.json().catch(() => ({}))
      if (!response.ok) {
        setError(apiErrorMessage(body, "查詢 Ragic 狀態失敗", "Failed to load the Ragic status"))
        return
      }
      setStatus(body)
    },
    [apiErrorMessage, sessionId]
  )

  const canFinalizeSession =
    sessionStatus === "closed" || sessionStatus === "expired" || sessionStatus === "voided"

  useEffect(() => {
    void load()
  }, [load])

  async function sync(scope: "session" | "failed") {
    setError("")
    setIsPending(true)
    const response = await fetch("/api/admin/ragic/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scope, sessionId })
    })
    const body = await response.json().catch(() => ({}))
    setIsPending(false)
    if (!response.ok) {
      setError(apiErrorMessage(body, "Ragic 同步失敗", "Ragic sync failed"))
      return
    }
    await load()
    const queued = body.summary?.queued ?? 0
    showToast(
      t(`Ragic 已加入 ${queued} 筆同步工作佇列`, `Queued ${queued} Ragic sync jobs`),
      "success"
    )
  }

  const counts = status?.counts
  return (
    <section className="panel">
      <div className="panel-header">
        <div>
          <h2>{t("Ragic 同步", "Ragic sync")}</h2>
          <p>
            {t(
              "Ragic 是 PostgreSQL 的管理與報表副本，不會影響學生點名。連線：",
              "Ragic is a management and reporting copy of PostgreSQL and does not affect student check-in. Connection: "
            )}
            {status?.reachable
              ? t("正常", "OK")
              : status?.enabled
                ? t("失敗", "Failed")
                : t("未啟用", "Disabled")}
          </p>
        </div>
        <span className={`badge ${status?.enabled ? "active" : ""}`}>
          {status?.enabled ? t("已啟用", "Enabled") : t("未啟用", "Disabled")}
        </span>
      </div>
      {status?.enabled && !status.configured && (
        <p className="status-card error">
          {t(
            "Ragic 已啟用，但環境變數或 Field ID 尚未完整設定。",
            "Ragic is enabled, but its environment variables or field IDs are not fully configured."
          )}
        </p>
      )}
      {status?.capacity && (
        <p className="text-muted text-sm">
          {t("Ragic 紀錄容量：", "Ragic record capacity: ")}
          {status.capacity.count} / {status.capacity.limit}
          {status.capacity.atCapacity
            ? t(
                "（已達免費版上限；不會影響 PostgreSQL 點名）",
                " (free plan limit reached; PostgreSQL roll calls are not affected)"
              )
            : status.capacity.warning
              ? t("（已達 90%，請注意免費版上限）", " (90% used; watch the free plan limit)")
              : ""}
        </p>
      )}
      {status?.capacityError && (
        <p className="text-muted text-sm">
          {t("容量查詢：", "Capacity check: ")}
          {localizeServerMessage(status.capacityError, locale, {
            zh: status.capacityError,
            en: status.capacityError
          })}
        </p>
      )}
      {!canFinalizeSession && (
        <p className="text-muted text-sm">
          {t(
            "課次結束後才能建立全班出缺席快照；目前只會同步已產生的學生出席資料。",
            "A full-class attendance snapshot can be created only after the session ends. For now, only existing student attendance is synced."
          )}
        </p>
      )}
      <div className="stat-grid compact" style={{ marginTop: 12 }}>
        <div className="stat-card">
          <span>{t("成功", "Succeeded")}</span>
          <strong>{counts?.success ?? 0}</strong>
        </div>
        <div className="stat-card">
          <span>{t("待同步", "Pending")}</span>
          <strong>{counts?.pending ?? 0}</strong>
        </div>
        <div className="stat-card">
          <span>{t("失敗", "Failed")}</span>
          <strong>{counts?.failed ?? 0}</strong>
        </div>
        <div className="stat-card">
          <span>{t("最後成功", "Last success")}</span>
          <strong className="text-sm">{status?.lastSuccessfulSync ?? "—"}</strong>
        </div>
      </div>
      <div className="toolbar" style={{ marginTop: 16 }}>
        <button
          className="btn secondary"
          type="button"
          disabled={isPending || !status?.enabled || !canFinalizeSession}
          onClick={() => void sync("session")}
        >
          {t("同步整個課次", "Sync whole session")}
        </button>
        <button
          className="btn secondary"
          type="button"
          disabled={isPending || !status?.enabled || (counts?.failed ?? 0) === 0}
          onClick={() => void sync("failed")}
        >
          {t("重試本課次失敗資料", "Retry failed records for this session")}
        </button>
        <button
          className="btn secondary"
          type="button"
          disabled={isPending}
          onClick={() => void load(true)}
        >
          {t("重新整理", "Refresh")}
        </button>
      </div>
      {error && <p style={{ color: "var(--color-error-text)" }}>{error}</p>}
      {status?.failures && status.failures.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <h3>{t("同步失敗清單", "Failed sync records")}</h3>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>{t("學生", "Student")}</th>
                  <th>{t("狀態", "Status")}</th>
                  <th>{t("錯誤訊息", "Error message")}</th>
                </tr>
              </thead>
              <tbody>
                {status.failures.map((failure) => (
                  <tr key={failure.id}>
                    <td>
                      {failure.studentName ?? "—"}
                      {failure.studentCode
                        ? t(`（${failure.studentCode}）`, ` (${failure.studentCode})`)
                        : ""}
                    </td>
                    <td>
                      {retryStateLabel(t, failure.retryState, failure.attempts, status.maxAttempts)}
                      <span className="text-muted text-sm">{failure.lastAttemptAt ?? ""}</span>
                    </td>
                    <td>
                      {failure.lastError
                        ? localizeServerMessage(failure.lastError, locale, {
                            zh: failure.lastError,
                            en: failure.lastError
                          })
                        : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  )
}
