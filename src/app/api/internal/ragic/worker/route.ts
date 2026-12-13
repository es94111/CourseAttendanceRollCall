import { timingSafeEqual } from "node:crypto"
import { error, handleRouteError, json } from "@/lib/api"
import { isRagicEnabled } from "@/lib/ragic"
import { processRagicSyncJobs } from "@/lib/ragic-sync"
import { readRagicWorkerBatchSize } from "@/lib/ragic-worker"

function hasValidWorkerToken(request: Request) {
  const expected = process.env.RAGIC_WORKER_TOKEN?.trim()
  const authorization = request.headers.get("authorization") ?? ""
  const actual = authorization.replace(/^Bearer\s+/i, "").trim()
  if (!expected || !actual) return false

  const expectedBytes = Buffer.from(expected)
  const actualBytes = Buffer.from(actual)
  return expectedBytes.length === actualBytes.length && timingSafeEqual(expectedBytes, actualBytes)
}

export async function POST(request: Request) {
  // 比照 log-retention 端點：token 缺失或短於 32 bytes 時回 503 停用，
  // 不是 401——短 token 等於弱 token，不該讓呼叫端以為只是授權失敗。
  const configured = process.env.RAGIC_WORKER_TOKEN?.trim()
  if (!configured || Buffer.byteLength(configured) < 32) {
    return json({ error: "Ragic 同步尚未設定" }, { status: 503 })
  }
  if (!hasValidWorkerToken(request)) return error("未授權", 401)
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
