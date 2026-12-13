import { recheckAdminRole } from "@/lib/admin-users"
import { error, handleRouteError, json, requireAdmin } from "@/lib/api"
import { isRagicEnabled } from "@/lib/ragic"
import { processRagicSyncJobs, writeRagicManualResyncAudit } from "@/lib/ragic-sync"
import { readRagicWorkerBatchSize } from "@/lib/ragic-worker"

/**
 * 管理員手動觸發一次同步批次（「立即同步」）。
 * 直接在伺服器端呼叫共用核心，不經過 /api/internal/ragic/worker，
 * 瀏覽器端因此不需要、也不會拿到 RAGIC_WORKER_TOKEN。
 */
export async function POST() {
  const guard = await requireAdmin("POST")
  if ("response" in guard) return guard.response
  if (!isRagicEnabled()) return error("Ragic 尚未啟用", 409)

  try {
    // 執行前重讀角色（E L3）：processRagicSyncJobs 會打外部 Ragic API，
    // 不包進交易；至少在執行前一刻確認操作者仍是管理員。
    if (!(await recheckAdminRole(guard.user.id))) return error("權限不足", 403)
    const summary = await processRagicSyncJobs({}, { limit: readRagicWorkerBatchSize() })
    const result = {
      processed: summary.processed,
      succeeded: summary.succeeded,
      failed: summary.failed
    }

    await writeRagicManualResyncAudit({
      actorId: guard.user.id,
      actorEmail: guard.user.email ?? "",
      target: { scope: "immediate", ...result }
    })

    return json({
      message: result.processed === 0 ? "目前沒有待同步資料" : "Ragic 立即同步完成",
      summary: result
    })
  } catch (cause) {
    return handleRouteError(cause)
  }
}
