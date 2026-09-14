"use client"

import { useCallback, useEffect, useState } from "react"
import { useToast } from "@/components/shared/ToastProvider"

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

function retryStateLabel(state: RetryState, attempts: number, maxAttempts: number) {
  if (state === "permanent") return "永久失敗"
  if (state === "exhausted") return `已達重試上限（${attempts}/${maxAttempts}）`
  return `可重試（${attempts}/${maxAttempts}）`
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
        setError(body.error ?? "查詢 Ragic 狀態失敗")
        return
      }
      setStatus(body)
    },
    [sessionId]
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
      setError(body.error ?? "Ragic 同步失敗")
      return
    }
    await load()
    showToast(`Ragic 已加入 ${body.summary?.queued ?? 0} 筆同步工作佇列`, "success")
  }

  const counts = status?.counts
  return (
    <section className="panel">
      <div className="panel-header">
        <div>
          <h2>Ragic 同步</h2>
          <p>
            Ragic 是 PostgreSQL 的管理與報表副本，不會影響學生點名。連線：
            {status?.reachable ? "正常" : status?.enabled ? "失敗" : "未啟用"}
          </p>
        </div>
        <span className={`badge ${status?.enabled ? "active" : ""}`}>
          {status?.enabled ? "已啟用" : "未啟用"}
        </span>
      </div>
      {status?.enabled && !status.configured && (
        <p className="status-card error">Ragic 已啟用，但環境變數或 Field ID 尚未完整設定。</p>
      )}
      {status?.capacity && (
        <p className="text-muted text-sm">
          Ragic 紀錄容量：{status.capacity.count} / {status.capacity.limit}
          {status.capacity.atCapacity
            ? "（已達免費版上限；不會影響 PostgreSQL 點名）"
            : status.capacity.warning
              ? "（已達 90%，請注意免費版上限）"
              : ""}
        </p>
      )}
      {status?.capacityError && (
        <p className="text-muted text-sm">容量查詢：{status.capacityError}</p>
      )}
      {!canFinalizeSession && (
        <p className="text-muted text-sm">
          課次結束後才能建立全班出缺席快照；目前只會同步已產生的學生出席資料。
        </p>
      )}
      <div className="stat-grid compact" style={{ marginTop: 12 }}>
        <div className="stat-card">
          <span>成功</span>
          <strong>{counts?.success ?? 0}</strong>
        </div>
        <div className="stat-card">
          <span>待同步</span>
          <strong>{counts?.pending ?? 0}</strong>
        </div>
        <div className="stat-card">
          <span>失敗</span>
          <strong>{counts?.failed ?? 0}</strong>
        </div>
        <div className="stat-card">
          <span>最後成功</span>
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
          同步整個課次
        </button>
        <button
          className="btn secondary"
          type="button"
          disabled={isPending || !status?.enabled || (counts?.failed ?? 0) === 0}
          onClick={() => void sync("failed")}
        >
          重試本課次失敗資料
        </button>
        <button
          className="btn secondary"
          type="button"
          disabled={isPending}
          onClick={() => void load(true)}
        >
          重新整理
        </button>
      </div>
      {error && <p style={{ color: "#b42318" }}>{error}</p>}
      {status?.failures && status.failures.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <h3>同步失敗清單</h3>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>學生</th>
                  <th>狀態</th>
                  <th>錯誤訊息</th>
                </tr>
              </thead>
              <tbody>
                {status.failures.map((failure) => (
                  <tr key={failure.id}>
                    <td>
                      {failure.studentName ?? "—"}
                      {failure.studentCode ? `（${failure.studentCode}）` : ""}
                    </td>
                    <td>
                      {retryStateLabel(failure.retryState, failure.attempts, status.maxAttempts)}
                      <span className="text-muted text-sm">{failure.lastAttemptAt ?? ""}</span>
                    </td>
                    <td>{failure.lastError ?? "—"}</td>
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
