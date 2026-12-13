// Ragic 同步排程：呼叫內部 worker 端點觸發同步。
// 驗證規則比照 scripts/log-retention-cron.mjs：只允許 HTTPS（本機回環才允 HTTP）、
// 拒絕 URL 帶帳密／查詢／hash、token 至少 32 字元且不得是 .env.example 的佔位值
//（佔位值是公開字串，長度檢查攔不住）。過去此腳本對 URL 零驗證，
// 環境變數被竄改時可把 worker token 送到任意站。
const workerUrlRaw = (process.env.RAGIC_WORKER_URL ?? "").trim()
const workerToken = (process.env.RAGIC_WORKER_TOKEN ?? "").trim()

// 與 src/lib/secrets.ts 的佔位值特徵同步：公開範本字串不得當作正式密鑰。
const PLACEHOLDER_TOKEN_PATTERNS = [
  "replace-with",
  "replace_with",
  "change-me",
  "change_me",
  "changeme",
  "invalid_placeholder",
  "your-secret",
  "your_secret",
  "placeholder",
  "example-secret",
  "password",
  "secret123"
]

function isValidWorkerToken(token) {
  if (Buffer.byteLength(token) < 32) return false
  const lowered = token.toLowerCase()
  return !PLACEHOLDER_TOKEN_PATTERNS.some((pattern) => lowered.includes(pattern))
}

function isLoopbackHost(hostname) {
  return ["localhost", "127.0.0.1", "[::1]", "::1"].includes(hostname.toLowerCase())
}

// M6 主機白名單：已設定 NEXTAUTH_URL／AUTH_URL 時，worker 網址的主機必須
// 與對外網址相同（本機回環之間視為同一主機，例如 localhost 與 127.0.0.1），
// 防止環境變數被竄改時把 token 送到攻擊者的同網域外站。未設定時不檢查。
function isAllowedCronHost(url) {
  const expectedRaw = (process.env.NEXTAUTH_URL ?? process.env.AUTH_URL ?? "").trim()
  if (!expectedRaw) return true
  let expected
  try {
    expected = new URL(expectedRaw)
  } catch {
    return true
  }
  if (url.hostname === expected.hostname) return true
  return isLoopbackHost(url.hostname) && isLoopbackHost(expected.hostname)
}

let workerUrl
try {
  workerUrl = new URL(workerUrlRaw)
  const localHttp =
    workerUrl.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(workerUrl.hostname)
  if (
    (workerUrl.protocol !== "https:" && !localHttp) ||
    workerUrl.username ||
    workerUrl.password ||
    workerUrl.search ||
    workerUrl.hash ||
    !isValidWorkerToken(workerToken) ||
    !isAllowedCronHost(workerUrl)
  ) {
    throw new Error("Invalid configuration")
  }
} catch {
  console.error(
    "[ragic-worker] 請設定有效 HTTPS worker 網址及至少 32 字元的專用密鑰（不得使用佔位值）；僅本機允許 HTTP，網址主機須與 NEXTAUTH_URL 一致"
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
