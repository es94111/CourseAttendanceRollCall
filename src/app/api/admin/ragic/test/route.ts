import { handleRouteError, json, requireAdmin } from "@/lib/api"
import {
  getRagicConfig,
  RagicConfigError,
  safeRagicErrorMessage,
  testRagicConnection
} from "@/lib/ragic"

export async function POST() {
  const guard = await requireAdmin()
  if ("response" in guard) return guard.response
  try {
    // Validate the server-side configuration before making a network request.
    getRagicConfig()
    const result = await testRagicConnection()
    return json(result, { status: result.reachable || !result.enabled ? 200 : 503 })
  } catch (cause) {
    if (cause instanceof RagicConfigError) {
      return json({ error: safeRagicErrorMessage(cause) }, { status: 400 })
    }
    return handleRouteError(cause)
  }
}
