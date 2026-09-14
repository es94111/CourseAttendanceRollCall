const DEFAULT_BATCH_SIZE = 25
const MAX_BATCH_SIZE = 100

/**
 * 管理員「立即同步」與 Railway Cron Worker 共用同一個批次大小來源，
 * 兩條觸發路徑才會處理相同規模的工作並套用相同上限。
 */
export function readRagicWorkerBatchSize() {
  const raw = process.env.RAGIC_WORKER_BATCH_SIZE?.trim()
  if (!raw) return DEFAULT_BATCH_SIZE
  const parsed = Number(raw)
  if (!Number.isFinite(parsed)) return DEFAULT_BATCH_SIZE
  return Math.min(Math.max(Math.trunc(parsed), 1), MAX_BATCH_SIZE)
}
