"use client"

import { useCallback, useEffect, useState } from "react"
import { usePreferences } from "@/components/shared/PreferencesProvider"
import { useToast } from "@/components/shared/ToastProvider"
import { localizeServerMessage } from "@/lib/api-error-messages"

type RetryState = "permanent" | "exhausted" | "retryable"

interface SyncFailure {
  id: string
  sessionId: string
  studentId: string
  externalKey: string
  attempts: number
  retryState: RetryState
  lastError: string | null
  lastAttemptAt: string | null
  studentCode: string | null
  studentName: string | null
  courseName: string | null
  sessionTime: string | null
}

interface DashboardStatus {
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

function SyncFailureList({
  failures,
  maxAttempts
}: {
  failures: SyncFailure[]
  maxAttempts: number
}) {
  const { locale, t } = usePreferences()
  if (failures.length === 0) return null
  return (
    <div className="panel" style={{ marginTop: 16 }}>
      <div className="panel-header">
        <div>
          <h3>{t("同步失敗清單", "Failed sync records")}</h3>
          <p className="text-muted text-sm">
            {t(
              `最多顯示 20 筆；可重試項目會由 Worker 自動重試（上限 ${maxAttempts} 次），永久失敗或已達上限者請先修正 Ragic 表單或資料，再按「重新同步失敗資料」。`,
              `Up to 20 records are shown. Retryable items are retried automatically by the worker (up to ${maxAttempts} times). For permanent failures or items at the limit, fix the Ragic form or data first, then press “Resync failed records”.`
            )}
          </p>
        </div>
      </div>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>{t("學生", "Student")}</th>
              <th>{t("課次", "Session")}</th>
              <th>{t("狀態", "Status")}</th>
              <th>{t("錯誤訊息", "Error message")}</th>
            </tr>
          </thead>
          <tbody>
            {failures.map((failure) => (
              <tr key={failure.id}>
                <td>
                  {failure.studentName ?? "—"}
                  {failure.studentCode
                    ? t(`（${failure.studentCode}）`, ` (${failure.studentCode})`)
                    : ""}
                </td>
                <td>
                  {failure.courseName ?? "—"}
                  <span className="text-muted text-sm">{failure.sessionTime ?? ""}</span>
                </td>
                <td>
                  {failure.retryState === "permanent"
                    ? t("永久失敗", "Permanent failure")
                    : failure.retryState === "exhausted"
                      ? t(
                          `已達重試上限（${failure.attempts}/${maxAttempts}）`,
                          `Retry limit reached (${failure.attempts}/${maxAttempts})`
                        )
                      : t(
                          `可重試（${failure.attempts}/${maxAttempts}）`,
                          `Retryable (${failure.attempts}/${maxAttempts})`
                        )}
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
  )
}

export function RagicDashboard() {
  const { showToast } = useToast()
  const { locale, t, apiErrorMessage } = usePreferences()
  const [status, setStatus] = useState<DashboardStatus | null>(null)
  const [error, setError] = useState("")
  const [testing, setTesting] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [immediateSyncing, setImmediateSyncing] = useState(false)
  const [startDate, setStartDate] = useState("")
  const [endDate, setEndDate] = useState("")

  const load = useCallback(
    async (forceCapacity = false) => {
      const response = await fetch(`/api/admin/ragic/status${forceCapacity ? "?refresh=true" : ""}`)
      const body = await response.json().catch(() => ({}))
      if (!response.ok) {
        setError(apiErrorMessage(body, "查詢 Ragic 狀態失敗", "Failed to load the Ragic status"))
        return
      }
      setStatus(body)
    },
    [apiErrorMessage]
  )

  useEffect(() => {
    void load()
  }, [load])

  async function testConnection() {
    setTesting(true)
    setError("")
    const response = await fetch("/api/admin/ragic/test", { method: "POST" })
    const body = await response.json().catch(() => ({}))
    setTesting(false)
    if (!response.ok) {
      setError(apiErrorMessage(body, "Ragic 連線測試失敗", "Ragic connection test failed"))
      return
    }
    showToast(
      apiErrorMessage(body, "Ragic 連線測試完成", "Ragic connection test complete"),
      body.reachable ? "success" : "error"
    )
    await load()
  }

  async function sync(scope: "failed" | "range") {
    if (scope === "range" && (!startDate || !endDate)) {
      setError(t("請先選擇開始日期與結束日期", "Please choose a start date and an end date first"))
      return
    }
    setSyncing(true)
    setError("")
    const response = await fetch("/api/admin/ragic/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scope,
        ...(startDate ? { startDate } : {}),
        ...(endDate ? { endDate } : {})
      })
    })
    const body = await response.json().catch(() => ({}))
    setSyncing(false)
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

  async function runImmediateSync() {
    setImmediateSyncing(true)
    setError("")
    try {
      const response = await fetch("/api/admin/ragic/run", { method: "POST" })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) {
        setError(apiErrorMessage(body, "Ragic 立即同步失敗", "Ragic sync run failed"))
        return
      }
      await load()
      const summary = body.summary ?? { processed: 0, succeeded: 0, failed: 0 }
      if (!summary.processed) {
        showToast(apiErrorMessage(body, "目前沒有待同步資料", "Nothing is waiting to sync"), "info")
        return
      }
      showToast(
        t(
          `Ragic 同步完成：成功 ${summary.succeeded} 筆，失敗 ${summary.failed} 筆`,
          `Ragic sync complete: ${summary.succeeded} succeeded, ${summary.failed} failed`
        ),
        summary.failed > 0 ? "error" : "success"
      )
    } catch {
      setError(t("Ragic 立即同步失敗", "Ragic sync run failed"))
    } finally {
      setImmediateSyncing(false)
    }
  }

  const counts = status?.counts
  const queueDepth = (counts?.pending ?? 0) + (counts?.failed ?? 0)
  return (
    <section className="panel">
      <div className="panel-header">
        <div>
          <h2>{t("同步狀態", "Sync status")}</h2>
          <p>
            {t(
              "PostgreSQL 是唯一權威資料來源；Ragic 僅作為查詢與報表副本。",
              "PostgreSQL is the only source of truth. Ragic is just a copy for lookups and reports."
            )}
          </p>
        </div>
        <span className={`badge ${status?.enabled ? "active" : ""}`}>
          {status?.enabled
            ? t("Ragic：已啟用", "Ragic: enabled")
            : t("Ragic：未啟用", "Ragic: disabled")}
        </span>
      </div>
      {status?.enabled && (!status.configured || !status.workerConfigured) && (
        <div className="status-card error">
          <strong>{t("設定未完成", "Setup incomplete")}</strong>
          <p>
            {t(
              "請檢查 Railway 的 Ragic API Key、官方主機、表單路徑、Worker Token 與 Field ID。",
              "Check the Ragic API key, official host, form path, worker token and field IDs in Railway."
            )}
          </p>
        </div>
      )}
      <div className="stat-grid compact" style={{ marginTop: 16 }}>
        <div className="stat-card">
          <span>{t("成功", "Succeeded")}</span>
          <strong>{counts?.success ?? 0}</strong>
        </div>
        <div className="stat-card">
          <span>{t("待同步", "Pending")}</span>
          <strong>{counts?.pending ?? 0}</strong>
        </div>
        <div className="stat-card">
          <span>{t("同步中", "Syncing")}</span>
          <strong>{counts?.syncing ?? 0}</strong>
        </div>
        <div className="stat-card">
          <span>{t("失敗", "Failed")}</span>
          <strong>{counts?.failed ?? 0}</strong>
        </div>
      </div>
      <p className="text-muted text-sm" style={{ marginTop: 12 }}>
        {t("最後成功同步：", "Last successful sync: ")}
        {status?.lastSuccessfulSync ?? "—"}
        {t("；連線：", "; connection: ")}
        {status?.reachable
          ? t("正常", "OK")
          : status?.enabled
            ? t("失敗", "Failed")
            : t("未啟用", "Disabled")}
        {status?.capacity &&
          t(
            `；容量 ${status.capacity.count} / ${status.capacity.limit}`,
            `; capacity ${status.capacity.count} / ${status.capacity.limit}`
          )}
      </p>
      {status?.capacity?.warning && (
        <div className="status-card warning">
          {status.capacity.atCapacity
            ? t(
                "Ragic 免費版資料已達 1,000 筆上限；新的同步工作會保留在失敗佇列，原始資料仍保留於 PostgreSQL。",
                "The Ragic free plan has reached its 1,000-record limit. New sync jobs stay in the failed queue; the original data remains in PostgreSQL."
              )
            : t(
                "Ragic 免費版資料即將達到 1,000 筆上限；原始資料仍保留於 PostgreSQL。",
                "The Ragic free plan is close to its 1,000-record limit. The original data remains in PostgreSQL."
              )}
        </div>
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
      <div className="status-card info">
        <strong>{t("待處理工作", "Pending work")}</strong>
        <p>
          {queueDepth > 0
            ? t(
                `目前有 ${counts?.pending ?? 0} 筆待同步、${counts?.failed ?? 0} 筆失敗工作等待處理；按「立即同步」會立刻處理下一批，不必等待 Railway Worker 排程。`,
                `${counts?.pending ?? 0} pending and ${counts?.failed ?? 0} failed jobs are waiting. Press “Sync now” to process the next batch immediately instead of waiting for the Railway worker schedule.`
              )
            : t(
                "目前沒有待同步資料；按「立即同步」會再檢查一次佇列。",
                "Nothing is waiting to sync. Press “Sync now” to check the queue again."
              )}
        </p>
        <p className="text-muted text-sm">
          {t(
            "「立即同步」立即執行同步佇列；「重新同步失敗資料」與「同步日期範圍」只會建立同步工作，不會直接呼叫 Ragic。",
            "“Sync now” runs the sync queue immediately. “Resync failed records” and “Sync date range” only create sync jobs and do not call Ragic directly."
          )}
        </p>
        <div className="toolbar" style={{ marginTop: 12 }}>
          <button
            className="btn"
            type="button"
            disabled={immediateSyncing || !status?.enabled}
            onClick={() => void runImmediateSync()}
          >
            {immediateSyncing ? t("正在同步…", "Syncing…") : t("立即同步", "Sync now")}
          </button>
          <button className="btn secondary" type="button" onClick={() => void load(true)}>
            {t("重新整理", "Refresh")}
          </button>
        </div>
      </div>
      {status?.failures && (
        <SyncFailureList failures={status.failures} maxAttempts={status.maxAttempts ?? 5} />
      )}
      <div className="toolbar" style={{ marginTop: 16 }}>
        <button
          className="btn secondary"
          type="button"
          disabled={testing}
          onClick={() => void testConnection()}
        >
          {testing ? t("測試中…", "Testing…") : t("測試 Ragic 連線", "Test Ragic connection")}
        </button>
        <button
          className="btn secondary"
          type="button"
          disabled={syncing || !status?.enabled}
          onClick={() => void sync("failed")}
        >
          {syncing
            ? t("加入中…", "Queuing…")
            : t("重新同步失敗資料（加入佇列）", "Resync failed records (queue)")}
        </button>
      </div>
      <div className="field" style={{ marginTop: 20 }}>
        <span className="field-label">
          {t(
            "同步指定日期範圍（加入佇列，可用於目前學期）",
            "Sync a date range (queued; useful for the current term)"
          )}
        </span>
        <div className="toolbar">
          <input
            type="date"
            aria-label={t("開始日期", "Start date")}
            value={startDate}
            onChange={(event) => setStartDate(event.target.value)}
          />
          <span>{t("至", "to")}</span>
          <input
            type="date"
            aria-label={t("結束日期", "End date")}
            value={endDate}
            onChange={(event) => setEndDate(event.target.value)}
          />
          <button
            className="btn secondary"
            type="button"
            disabled={syncing || !status?.enabled}
            onClick={() => void sync("range")}
          >
            {t("同步日期範圍", "Sync date range")}
          </button>
        </div>
      </div>
      {error && (
        <p style={{ color: "var(--color-error-text)" }} role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
