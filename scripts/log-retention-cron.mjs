const token = (process.env.LOG_RETENTION_TOKEN ?? "").trim()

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

function isValidRetentionToken(value) {
  if (Buffer.byteLength(value) < 32) return false
  const lowered = value.toLowerCase()
  return !PLACEHOLDER_TOKEN_PATTERNS.some((pattern) => lowered.includes(pattern))
}

function isLoopbackHost(hostname) {
  return ["localhost", "127.0.0.1", "[::1]", "::1"].includes(hostname.toLowerCase())
}

// M6 主機白名單：已設定 NEXTAUTH_URL／AUTH_URL 時，清理網址的主機必須與
// 對外網址相同（本機回環之間視為同一主機），防止環境變數被竄改時把
// token 送到攻擊者的同網域外站。未設定時不檢查。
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

let url
try {
  url = new URL(process.env.LOG_RETENTION_URL ?? "")
  const localHttp =
    url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  if (
    (url.protocol !== "https:" && !localHttp) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !isValidRetentionToken(token) ||
    !isAllowedCronHost(url)
  ) {
    throw new Error("Invalid configuration")
  }
} catch {
  console.error(
    "[log-retention] 請設定有效 HTTPS 清理網址及至少 32 字元的專用密鑰（不得使用佔位值）；僅本機允許 HTTP，網址主機須與 NEXTAUTH_URL 一致"
  )
  process.exit(1)
}

try {
  for (let batch = 1; batch <= 20; batch += 1) {
    const response = await fetch(url, {
      method: "POST",
      headers: { accept: "application/json", authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(45000)
    })
    if (!response.ok) throw new Error("Cleanup request failed")
    const summary = await response.json()
    if (
      typeof summary.skipped !== "boolean" ||
      summary.batchSize !== 1000 ||
      ![summary.auditDeleted, summary.errorDeleted].every(
        (count) => Number.isInteger(count) && count >= 0 && count <= summary.batchSize
      )
    ) {
      throw new Error("Invalid cleanup summary")
    }
    console.log(
      JSON.stringify({
        batch,
        skipped: summary.skipped,
        auditDeleted: summary.auditDeleted,
        errorDeleted: summary.errorDeleted
      })
    )
    if (
      summary.skipped ||
      (summary.auditDeleted < summary.batchSize && summary.errorDeleted < summary.batchSize)
    ) {
      break
    }
    if (batch === 20) {
      console.error("[log-retention] 已達本次 20 批上限，可能仍有到期紀錄，請再次執行")
      process.exitCode = 1
    }
  }
} catch {
  console.error("[log-retention] 清理未完成，請檢查連線、授權及資料庫狀態後重試")
  process.exitCode = 1
}
