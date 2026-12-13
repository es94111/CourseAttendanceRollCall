import { recheckAdminRole } from "@/lib/admin-users"
import { error, handleRouteError, json, requireAdmin } from "@/lib/api"
import { recordErrorEvent } from "@/lib/error-events"
import {
  getRagicConfig,
  RagicConfigError,
  safeRagicErrorMessage,
  testRagicConnection
} from "@/lib/ragic"

export async function POST() {
  const guard = await requireAdmin("POST")
  if ("response" in guard) return guard.response
  try {
    // 執行前重讀角色（E L3）：testRagicConnection 會對外打 Ragic API，
    // 不包進交易；至少在執行前一刻確認操作者仍是管理員。
    if (!(await recheckAdminRole(guard.user.id))) return error("權限不足", 403)
    // Validate the server-side configuration before making a network request.
    getRagicConfig()
    const result = await testRagicConnection()
    return json(result, { status: result.reachable || !result.enabled ? 200 : 503 })
  } catch (cause) {
    if (cause instanceof RagicConfigError) {
      // 回應格式維持不變，但設定錯誤也要比照其他錯誤留下錯誤事件紀錄。
      void recordErrorEvent({
        code: "VALIDATION_ERROR",
        httpStatus: 400,
        message: safeRagicErrorMessage(cause),
        path: "/api/admin/ragic/test",
        method: "POST",
        userId: guard.user.id,
        userEmail: guard.user.email ?? undefined
      })
      return json({ error: safeRagicErrorMessage(cause) }, { status: 400 })
    }
    return handleRouteError(cause)
  }
}
