const workerUrl = (process.env.RAGIC_WORKER_URL ?? "").trim()
const workerToken = (process.env.RAGIC_WORKER_TOKEN ?? "").trim()

if (!workerUrl || !workerToken) {
  console.error("[ragic-worker] RAGIC_WORKER_URL 與 RAGIC_WORKER_TOKEN 必須設定")
  process.exit(1)
}

const controller = new AbortController()
const timeout = setTimeout(() => controller.abort(), 90_000)

try {
  const response = await fetch(workerUrl, {
    method: "POST",
    headers: {
      accept: "application/json",
      authorization: `Bearer ${workerToken}`
    },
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
