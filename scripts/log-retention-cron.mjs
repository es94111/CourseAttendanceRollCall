// 日誌保留排程：呼叫內部清理端點，分批刪除過期稽核／錯誤紀錄。
// 驗證規則比照 scripts/ragic-sync-cron.mjs：只允許 HTTPS（本機回環才允 HTTP）、
// 拒絕 URL 帶帳密／查詢／hash、token 至少 32 字元且不得是 .env.example 的佔位值
//（佔位值是公開字串，長度檢查攔不住）或低熵值。
// 佔位值特徵、本機判定與主機白名單見共用模組 scripts/cron-config.mjs
//（與 src/lib/secrets.ts 同步，測試鎖定一致）。
import { isAllowedCronHost, isLocalHttpUrl, isValidCronToken } from "./cron-config.mjs"

const token = (process.env.LOG_RETENTION_TOKEN ?? "").trim()

let url
try {
  url = new URL(process.env.LOG_RETENTION_URL ?? "")
  if (
    (url.protocol !== "https:" && !isLocalHttpUrl(url)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !isValidCronToken(token) ||
    !isAllowedCronHost(url)
  ) {
    throw new Error("Invalid configuration")
  }
} catch {
  console.error(
    "[log-retention] 請設定有效 HTTPS 清理網址及至少 32 字元的專用密鑰（不得使用佔位值或低熵值）；僅本機允許 HTTP，網址來源須與 NEXTAUTH_URL 一致（未設定 NEXTAUTH_URL 時僅允許 http://localhost:3000）"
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
