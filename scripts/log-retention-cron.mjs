// 日誌保留排程：呼叫內部清理端點，分批刪除過期稽核／錯誤紀錄。
// 驗證規則比照 scripts/ragic-sync-cron.mjs：只允許 HTTPS（本機回環才允 HTTP）、
// 拒絕 URL 帶帳密／查詢／hash、token 至少 32 字元且不得是 .env.example 的佔位值
//（佔位值是公開字串，長度檢查攔不住）或低熵值。
// 佔位值特徵、本機判定與主機白名單見共用模組 scripts/cron-config.mjs
//（與 src/lib/secrets.ts 同步，測試鎖定一致）。
import {
  isAllowedCronHost,
  isExpectedCronPath,
  isLocalHttpUrl,
  isValidCronToken
} from "./cron-config.mjs"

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
    !isExpectedCronPath(url, "/api/internal/log-retention") ||
    !isValidCronToken(token) ||
    !isAllowedCronHost(url)
  ) {
    throw new Error("Invalid configuration")
  }
} catch {
  console.error(
    "[log-retention] 請設定有效 HTTPS 清理網址（路徑必須是 /api/internal/log-retention）及至少 32 字元的專用密鑰（不得使用佔位值或低熵值）；僅本機允許 HTTP，網址來源須與 NEXTAUTH_URL 一致（未設定 NEXTAUTH_URL 時僅允許 http://localhost:3000）"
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
      ) ||
      // Turnstile 清理筆數由 v0.14.0 的 purgeExpiredLogs 回傳（A L2）；
      // 舊版回應沒有這兩個欄位時視為 0／false，不要因此拒絕整批摘要。
      (summary.turnstileDeleted !== undefined &&
        !(Number.isInteger(summary.turnstileDeleted) && summary.turnstileDeleted >= 0)) ||
      (summary.turnstileCleanupFailed !== undefined &&
        typeof summary.turnstileCleanupFailed !== "boolean")
    ) {
      throw new Error("Invalid cleanup summary")
    }
    const turnstileDeleted = summary.turnstileDeleted ?? 0
    const turnstileCleanupFailed = summary.turnstileCleanupFailed ?? false
    console.log(
      JSON.stringify({
        batch,
        skipped: summary.skipped,
        auditDeleted: summary.auditDeleted,
        errorDeleted: summary.errorDeleted,
        turnstileDeleted,
        turnstileCleanupFailed
      })
    )
    // Turnstile 清理失敗只記在應用程式日誌的警告（A L2）：排程輸出看不到
    // 就沒人會發現。清理失敗不影響本批稽核／錯誤紀錄的清理，繼續跑完
    // 剩餘批次，但以非零結束碼收尾，讓排程監控能發現。
    if (turnstileCleanupFailed) {
      console.error(
        "[log-retention] Turnstile 過期紀錄清理失敗，請檢查應用程式日誌 turnstile_expired_cleanup_failed"
      )
      process.exitCode = 1
    }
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
