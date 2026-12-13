// Ragic 同步排程：呼叫內部 worker 端點觸發同步。
// 驗證規則比照 scripts/log-retention-cron.mjs：只允許 HTTPS（本機回環才允 HTTP）、
// 拒絕 URL 帶帳密／查詢／hash、token 至少 32 字元且不得是 .env.example 的佔位值
//（佔位值是公開字串，長度檢查攔不住）或低熵值。過去此腳本對 URL 零驗證，
// 環境變數被竄改時可把 worker token 送到任意站。
// 佔位值特徵、本機判定與主機白名單見共用模組 scripts/cron-config.mjs
//（與 src/lib/secrets.ts 同步，測試鎖定一致）。
import {
  isAllowedCronHost,
  isExpectedCronPath,
  isLocalHttpUrl,
  isValidCronToken
} from "./cron-config.mjs"

const workerUrlRaw = (process.env.RAGIC_WORKER_URL ?? "").trim()
const workerToken = (process.env.RAGIC_WORKER_TOKEN ?? "").trim()

let workerUrl
try {
  workerUrl = new URL(workerUrlRaw)
  if (
    (workerUrl.protocol !== "https:" && !isLocalHttpUrl(workerUrl)) ||
    workerUrl.username ||
    workerUrl.password ||
    workerUrl.search ||
    workerUrl.hash ||
    !isExpectedCronPath(workerUrl, "/api/internal/ragic/worker") ||
    !isValidCronToken(workerToken) ||
    !isAllowedCronHost(workerUrl)
  ) {
    throw new Error("Invalid configuration")
  }
} catch {
  console.error(
    "[ragic-worker] 請設定有效 HTTPS worker 網址（路徑必須是 /api/internal/ragic/worker）及至少 32 字元的專用密鑰（不得使用佔位值或低熵值）；僅本機允許 HTTP，網址來源須與 NEXTAUTH_URL 一致（未設定 NEXTAUTH_URL 時僅允許 http://localhost:3000）"
  )
  process.exit(1)
}

// 每筆工作最多需要 2-3 次 Ragic API 呼叫，預設批次 25 筆可能遠超過原本的
// 90 秒上限。這裡只作為 worker 卡死時的上限保護，排程重疊另有 job claim 保護。
const WORKER_TIMEOUT_MS = 600_000

const controller = new AbortController()
const timeout = setTimeout(() => controller.abort(), WORKER_TIMEOUT_MS)

try {
  const response = await fetch(workerUrl, {
    method: "POST",
    headers: {
      accept: "application/json",
      authorization: `Bearer ${workerToken}`
    },
    redirect: "error",
    signal: controller.signal
  })

  if (!response.ok) {
    console.error(`[ragic-worker] worker request failed with HTTP ${response.status}`)
    process.exitCode = 1
  } else {
    const body = await response.json().catch(() => ({}))
    console.log(JSON.stringify(body))
  }
} catch (cause) {
  const message = cause instanceof Error ? cause.message : String(cause)
  console.error(`[ragic-worker] worker request failed: ${message}`)
  process.exitCode = 1
} finally {
  clearTimeout(timeout)
}
