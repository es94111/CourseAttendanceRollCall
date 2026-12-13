export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return
  // 啟動檢查先行：密鑰缺失／過短／佔位值直接拋錯拒絕啟動，服務帶著公開
  // 密鑰上線前就擋下，不可等到第一次請求或健康檢查之後才發現。
  // 建置期（`next build`）跳過，見 assertStartupSecrets()。
  const { assertStartupSecrets } = await import("./lib/secrets")
  assertStartupSecrets()
  const { registerStreamShutdown } = await import("./lib/stream-shutdown")
  registerStreamShutdown()
  const { runStartupMigrations } = await import("./lib/startup-migrate")
  await runStartupMigrations()
  // 接手上一個程序留在暫存檔、尚未寫入資料庫的錯誤事件與封鎖稽核。
  const { startEventSpool } = await import("./lib/event-spool")
  startEventSpool()
}
