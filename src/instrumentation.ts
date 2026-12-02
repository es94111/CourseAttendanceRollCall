export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return
  const { registerStreamShutdown } = await import("./lib/stream-shutdown")
  registerStreamShutdown()
  const { runStartupMigrations } = await import("./lib/startup-migrate")
  await runStartupMigrations()
}
