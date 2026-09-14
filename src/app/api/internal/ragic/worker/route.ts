import { timingSafeEqual } from "node:crypto"
import { error, handleRouteError, json } from "@/lib/api"
import { isRagicEnabled } from "@/lib/ragic"
import { processRagicSyncJobs } from "@/lib/ragic-sync"

const DEFAULT_BATCH_SIZE = 25
const MAX_BATCH_SIZE = 100

function hasValidWorkerToken(request: Request) {
  const expected = process.env.RAGIC_WORKER_TOKEN?.trim()
  const authorization = request.headers.get("authorization") ?? ""
  const actual = authorization.replace(/^Bearer\s+/i, "").trim()
  if (!expected || !actual) return false

  const expectedBytes = Buffer.from(expected)
  const actualBytes = Buffer.from(actual)
  return expectedBytes.length === actualBytes.length && timingSafeEqual(expectedBytes, actualBytes)
}

function readBatchSize() {
  const raw = process.env.RAGIC_WORKER_BATCH_SIZE?.trim()
  if (!raw) return DEFAULT_BATCH_SIZE
  const parsed = Number(raw)
  if (!Number.isFinite(parsed)) return DEFAULT_BATCH_SIZE
  return Math.min(Math.max(Math.trunc(parsed), 1), MAX_BATCH_SIZE)
}

export async function POST(request: Request) {
  if (!hasValidWorkerToken(request)) return error("未授權", 401)
  if (!isRagicEnabled()) {
    return json({ enabled: false, message: "Ragic 未啟用，沒有執行同步" })
  }

  try {
    const summary = await processRagicSyncJobs({}, { limit: readBatchSize() })
    return json({ enabled: true, summary })
  } catch (cause) {
    return handleRouteError(cause)
  }
}
