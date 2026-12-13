import { timingSafeEqual } from "node:crypto"
import { error, handleRouteError, json } from "@/lib/api"
import { isRagicEnabled } from "@/lib/ragic"
import { processRagicSyncJobs } from "@/lib/ragic-sync"
import { readRagicWorkerBatchSize } from "@/lib/ragic-worker"
import { tryValidateSecret } from "@/lib/secrets"

function hasValidWorkerToken(request: Request, expected: string) {
  const authorization = request.headers.get("authorization") ?? ""
  const actual = authorization.replace(/^Bearer\s+/i, "").trim()
  if (!actual) return false

  const expectedBytes = Buffer.from(expected)
  const actualBytes = Buffer.from(actual)
  return expectedBytes.length === actualBytes.length && timingSafeEqual(expectedBytes, actualBytes)
}

export async function POST(request: Request) {
  // 比照 log-retention 端點：token 缺失、短於 32 bytes 或是 .env.example 的
  // 佔位值時回 503 停用，不是 401——佔位值是公開字串，長度檢查攔不住，
  // 必須同時拒絕佔位值（見 src/lib/secrets.ts 的 validateSecret）。
  const configured = tryValidateSecret("RAGIC_WORKER_TOKEN", process.env.RAGIC_WORKER_TOKEN)
  if (!configured) {
    return json({ error: "Ragic 同步尚未設定" }, { status: 503 })
  }
  if (!hasValidWorkerToken(request, configured)) return error("未授權", 401)
  if (!isRagicEnabled()) {
    return json({ enabled: false, message: "Ragic 未啟用，沒有執行同步" })
  }

  try {
    const summary = await processRagicSyncJobs({}, { limit: readRagicWorkerBatchSize() })
    return json({ enabled: true, summary })
  } catch (cause) {
    return handleRouteError(cause)
  }
}
