import { handleRouteError, json, requireAdmin } from "@/lib/api"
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
