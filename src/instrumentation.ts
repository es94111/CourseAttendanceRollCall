export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return
  const { registerStreamShutdown } = await import("./lib/stream-shutdown")
  registerStreamShutdown()
  const { runStartupMigrations } = await import("./lib/startup-migrate")
  await runStartupMigrations()
  // 接手上一個程序留在暫存檔、尚未寫入資料庫的錯誤事件與封鎖稽核。
  const { startEventSpool } = await import("./lib/event-spool")
  startEventSpool()
}
