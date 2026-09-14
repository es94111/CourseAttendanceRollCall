"use client"

import { useCallback, useEffect, useState } from "react"
import { useToast } from "@/components/shared/ToastProvider"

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
  if (failures.length === 0) return null
  return (
    <div className="panel" style={{ marginTop: 16 }}>
      <div className="panel-header">
        <div>
          <h3>同步失敗清單</h3>
          <p className="text-muted text-sm">
            最多顯示 20 筆；可重試項目會由 Worker 自動重試（上限 {maxAttempts} 次），永久失敗或已達
            上限者請先修正 Ragic 表單或資料，再按「重新同步失敗資料」。
          </p>
        </div>
      </div>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>學生</th>
              <th>課次</th>
              <th>狀態</th>
              <th>錯誤訊息</th>
            </tr>
          </thead>
          <tbody>
            {failures.map((failure) => (
              <tr key={failure.id}>
                <td>
                  {failure.studentName ?? "—"}
                  {failure.studentCode ? `（${failure.studentCode}）` : ""}
                </td>
                <td>
                  {failure.courseName ?? "—"}
                  <span className="text-muted text-sm">{failure.sessionTime ?? ""}</span>
                </td>
                <td>
                  {failure.retryState === "permanent"
                    ? "永久失敗"
                    : failure.retryState === "exhausted"
                      ? `已達重試上限（${failure.attempts}/${maxAttempts}）`
                      : `可重試（${failure.attempts}/${maxAttempts}）`}
                  <span className="text-muted text-sm">{failure.lastAttemptAt ?? ""}</span>
                </td>
                <td>{failure.lastError ?? "—"}</td>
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
  const [status, setStatus] = useState<DashboardStatus | null>(null)
  const [error, setError] = useState("")
  const [testing, setTesting] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [immediateSyncing, setImmediateSyncing] = useState(false)
  const [startDate, setStartDate] = useState("")
  const [endDate, setEndDate] = useState("")

  const load = useCallback(async (forceCapacity = false) => {
    const response = await fetch(`/api/admin/ragic/status${forceCapacity ? "?refresh=true" : ""}`)
    const body = await response.json().catch(() => ({}))
    if (!response.ok) {
      setError(body.error ?? "查詢 Ragic 狀態失敗")
      return
    }
    setStatus(body)
  }, [])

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
      setError(body.error ?? body.message ?? "Ragic 連線測試失敗")
      return
    }
    showToast(body.message ?? "Ragic 連線測試完成", body.reachable ? "success" : "error")
    await load()
  }

  async function sync(scope: "failed" | "range") {
    if (scope === "range" && (!startDate || !endDate)) {
      setError("請先選擇開始日期與結束日期")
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
      setError(body.error ?? "Ragic 同步失敗")
      return
    }
    await load()
    showToast(`Ragic 已加入 ${body.summary?.queued ?? 0} 筆同步工作佇列`, "success")
  }

  async function runImmediateSync() {
    setImmediateSyncing(true)
    setError("")
    try {
      const response = await fetch("/api/admin/ragic/run", { method: "POST" })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) {
        setError(body.error ?? "Ragic 立即同步失敗")
        return
      }
      await load()
      const summary = body.summary ?? { processed: 0, succeeded: 0, failed: 0 }
      if (!summary.processed) {
        showToast(body.message ?? "目前沒有待同步資料", "info")
        return
      }
      showToast(
        `Ragic 同步完成：成功 ${summary.succeeded} 筆，失敗 ${summary.failed} 筆`,
        summary.failed > 0 ? "error" : "success"
      )
    } catch {
      setError("Ragic 立即同步失敗")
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
          <h2>同步狀態</h2>
          <p>PostgreSQL 是唯一權威資料來源；Ragic 僅作為查詢與報表副本。</p>
        </div>
        <span className={`badge ${status?.enabled ? "active" : ""}`}>
          {status?.enabled ? "Ragic：已啟用" : "Ragic：未啟用"}
        </span>
      </div>
      {status?.enabled && (!status.configured || !status.workerConfigured) && (
        <div className="status-card error">
          <strong>設定未完成</strong>
          <p>請檢查 Railway 的 Ragic API Key、官方主機、表單路徑、Worker Token 與 Field ID。</p>
        </div>
      )}
      <div className="stat-grid compact" style={{ marginTop: 16 }}>
        <div className="stat-card">
          <span>成功</span>
          <strong>{counts?.success ?? 0}</strong>
        </div>
        <div className="stat-card">
          <span>待同步</span>
          <strong>{counts?.pending ?? 0}</strong>
        </div>
        <div className="stat-card">
          <span>同步中</span>
          <strong>{counts?.syncing ?? 0}</strong>
        </div>
        <div className="stat-card">
          <span>失敗</span>
          <strong>{counts?.failed ?? 0}</strong>
        </div>
      </div>
      <p className="text-muted text-sm" style={{ marginTop: 12 }}>
        最後成功同步：{status?.lastSuccessfulSync ?? "—"}；連線：
        {status?.reachable ? "正常" : status?.enabled ? "失敗" : "未啟用"}
        {status?.capacity && `；容量 ${status.capacity.count} / ${status.capacity.limit}`}
      </p>
      {status?.capacity?.warning && (
        <div className="status-card warning">
          {status.capacity.atCapacity
            ? "Ragic 免費版資料已達 1,000 筆上限；新的同步工作會保留在失敗佇列，原始資料仍保留於 PostgreSQL。"
            : "Ragic 免費版資料即將達到 1,000 筆上限；原始資料仍保留於 PostgreSQL。"}
        </div>
      )}
      {status?.capacityError && (
        <p className="text-muted text-sm">容量查詢：{status.capacityError}</p>
      )}
      <div className="status-card info">
        <strong>待處理工作</strong>
        <p>
          {queueDepth > 0
            ? `目前有 ${counts?.pending ?? 0} 筆待同步、${counts?.failed ?? 0} 筆失敗工作等待處理；按「立即同步」會立刻處理下一批，不必等待 Railway Worker 排程。`
            : "目前沒有待同步資料；按「立即同步」會再檢查一次佇列。"}
        </p>
        <p className="text-muted text-sm">
          「立即同步」立即執行同步佇列；「重新同步失敗資料」與「同步日期範圍」只會建立同步工作，不會直接呼叫
          Ragic。
        </p>
        <div className="toolbar" style={{ marginTop: 12 }}>
          <button
            className="btn"
            type="button"
            disabled={immediateSyncing || !status?.enabled}
            onClick={() => void runImmediateSync()}
          >
            {immediateSyncing ? "正在同步…" : "立即同步"}
          </button>
          <button className="btn secondary" type="button" onClick={() => void load(true)}>
            重新整理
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
          {testing ? "測試中…" : "測試 Ragic 連線"}
        </button>
        <button
          className="btn secondary"
          type="button"
          disabled={syncing || !status?.enabled}
          onClick={() => void sync("failed")}
        >
          {syncing ? "加入中…" : "重新同步失敗資料（加入佇列）"}
        </button>
      </div>
      <div className="field" style={{ marginTop: 20 }}>
        <span className="field-label">同步指定日期範圍（加入佇列，可用於目前學期）</span>
        <div className="toolbar">
          <input
            type="date"
            value={startDate}
            onChange={(event) => setStartDate(event.target.value)}
          />
          <span>至</span>
          <input type="date" value={endDate} onChange={(event) => setEndDate(event.target.value)} />
          <button
            className="btn secondary"
            type="button"
            disabled={syncing || !status?.enabled}
            onClick={() => void sync("range")}
          >
            同步日期範圍
          </button>
        </div>
      </div>
      {error && (
        <p style={{ color: "#b42318" }} role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
