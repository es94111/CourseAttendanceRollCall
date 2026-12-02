declare global {
  var __rollcallStreamShutdown: AbortController | undefined
}

export function registerStreamShutdown() {
  if (globalThis.__rollcallStreamShutdown) return

  const controller = new AbortController()
  globalThis.__rollcallStreamShutdown = controller

  // Next.js drains HTTP requests on these signals. Close long-lived SSE streams so the drain can finish.
  const closeStreams = () => controller.abort()
  process.once("SIGTERM", closeStreams)
  process.once("SIGINT", closeStreams)
}

export function streamSignal(request: Request): AbortSignal {
  const shutdown = globalThis.__rollcallStreamShutdown
  return shutdown ? AbortSignal.any([request.signal, shutdown.signal]) : request.signal
}
