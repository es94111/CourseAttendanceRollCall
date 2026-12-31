const DEFAULT_BATCH_SIZE = 25
const MAX_BATCH_SIZE = 100

/**
 * 管理員的「立即同步」與 Ragic 同步排程共用同一個批次上限。
 */
export function readRagicWorkerBatchSize() {
  const raw = process.env.RAGIC_WORKER_BATCH_SIZE?.trim()
  if (!raw) return DEFAULT_BATCH_SIZE
  const parsed = Number(raw)
  if (!Number.isFinite(parsed)) return DEFAULT_BATCH_SIZE
  return Math.min(Math.max(Math.trunc(parsed), 1), MAX_BATCH_SIZE)
}
