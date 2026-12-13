import { spawn } from "node:child_process"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterEach, describe, expect, it } from "vitest"

const token = "test-only-retention-token-at-least-thirty-two-characters"
let server: Server | undefined

function run(url: string, secret = token, extraEnv: Record<string, string> = {}) {
  // 白名單比對 origin（協定＋主機＋埠號）：本機測試伺服器用隨機埠，
  // NEXTAUTH_URL 預設與目標網址同來源，否則白名單會因埠號不同而擋下；
  // 測試若明確傳了 NEXTAUTH_URL／AUTH_URL 則以測試值為準。
  const env: Record<string, string | undefined> = {
    ...process.env,
    ...extraEnv,
    LOG_RETENTION_URL: url,
    LOG_RETENTION_TOKEN: secret
  }
  if (!("NEXTAUTH_URL" in extraEnv) && !("AUTH_URL" in extraEnv)) {
    try {
      const target = new URL(url)
      if (["localhost", "127.0.0.1", "::1"].includes(target.hostname)) {
        env.NEXTAUTH_URL = target.origin
      }
    } catch {
      // 無效網址由腳本本身拒絕，這裡不改環境變數。
    }
  }
  return new Promise<{ code: number | null; output: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ["scripts/log-retention-cron.mjs"], {
      env: env as NodeJS.ProcessEnv,
      stdio: ["ignore", "pipe", "pipe"]
    })
    let output = ""
    child.stdout.on("data", (data) => {
      output += data
    })
    child.stderr.on("data", (data) => {
      output += data
    })
    child.on("error", reject)
    child.on("exit", (code) => resolve({ code, output }))
  })
}

async function listen(handler: Parameters<typeof createServer>[1]) {
  server = createServer(handler)
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/internal/log-retention`
}

afterEach(async () => {
  if (server) {
    await new Promise<void>((resolve, reject) =>
      server?.close((error) => (error ? reject(error) : resolve()))
    )
    server = undefined
  }
})

describe("retention scheduler CLI", () => {
  it.each([
    "http://example.test/api/internal/log-retention",
    "https://user:password@example.test/api/internal/log-retention",
    "https://example.test/api/internal/log-retention?token=secret",
    "not-a-url"
  ])("rejects unsafe configuration without printing secrets: %s", async (url) => {
    const result = await run(url)
    expect(result.code).toBe(1)
    expect(result.output).not.toContain(token)
    expect(result.output).not.toContain(url)
  })

  it("rejects an unset dedicated token before contacting the endpoint", async () => {
    expect((await run("https://example.test/api/internal/log-retention", "")).code).toBe(1)
  })

  it("rejects the .env.example placeholder token without contacting the endpoint", async () => {
    let calls = 0
    const url = await listen((_request, response) => {
      calls += 1
      response.end(
        JSON.stringify({ skipped: true, auditDeleted: 0, errorDeleted: 0, batchSize: 1000 })
      )
    })
    const result = await run(url, "replace-with-random-log-retention-token")
    expect(result.code).toBe(1)
    expect(result.output).not.toContain("replace-with-random-log-retention-token")
    expect(calls).toBe(0)
  })

  it("rejects a cleanup URL whose host differs from NEXTAUTH_URL (M6)", async () => {
    const result = await run("https://evil.example.test/api/internal/log-retention", token, {
      NEXTAUTH_URL: "https://example.test"
    })
    expect(result.code).toBe(1)
  })

  it("accepts a cleanup URL whose host matches NEXTAUTH_URL", async () => {
    let calls = 0
    const url = await listen((_request, response) => {
      calls += 1
      response.end(
        JSON.stringify({ skipped: true, auditDeleted: 0, errorDeleted: 0, batchSize: 1000 })
      )
    })
    const host = new URL(url).host
    const result = await run(url, token, { NEXTAUTH_URL: `http://${host}` })
    expect(result.code).toBe(0)
    expect(calls).toBe(1)
  })

  it("authenticates each batch and stops after both tables return partial batches", async () => {
    let calls = 0
    const url = await listen((request, response) => {
      calls += 1
      expect(request.method).toBe("POST")
      expect(request.headers.authorization).toBe(`Bearer ${token}`)
      response.setHeader("Content-Type", "application/json")
      response.end(
        JSON.stringify({
          skipped: false,
          auditDeleted: calls === 1 ? 1000 : 2,
          errorDeleted: 0,
          batchSize: 1000
        })
      )
    })
    expect((await run(url)).code).toBe(0)
    expect(calls).toBe(2)
  })

  it("stops rather than following redirects with credentials", async () => {
    let calls = 0
    const url = await listen((_request, response) => {
      calls += 1
      response.writeHead(302, { Location: "/other" }).end()
    })
    const result = await run(url)
    expect(result.code).toBe(1)
    expect(result.output).not.toContain(token)
    expect(calls).toBe(1)
  })

  it.each([
    { skipped: true, auditDeleted: 0, errorDeleted: 0, batchSize: 1000 },
    { skipped: false, auditDeleted: -1, errorDeleted: 0, batchSize: 1000 },
    { skipped: false, auditDeleted: 0, errorDeleted: 0, batchSize: 2000 }
  ])("handles skipped or invalid summaries without retrying: %j", async (summary) => {
    let calls = 0
    const url = await listen((_request, response) => {
      calls += 1
      response.end(JSON.stringify(summary))
    })
    expect((await run(url)).code).toBe(summary.skipped ? 0 : 1)
    expect(calls).toBe(1)
  })

  it("returns failure after twenty full batches so backlog can be monitored", async () => {
    let calls = 0
    const url = await listen((_request, response) => {
      calls += 1
      response.end(
        JSON.stringify({ skipped: false, auditDeleted: 1000, errorDeleted: 0, batchSize: 1000 })
      )
    })
    const result = await run(url)
    expect(result.code).toBe(1)
    expect(calls).toBe(20)
    expect(result.output).not.toContain(token)
  })

  it("does not print sensitive response bodies when a request fails", async () => {
    const url = await listen((_request, response) => response.writeHead(500).end(token))
    const result = await run(url)
    expect(result.code).toBe(1)
    expect(result.output).not.toContain(token)
  })

  it("prints Turnstile cleanup counts and exits non-zero when Turnstile cleanup failed (A L2)", async () => {
    const url = await listen((_request, response) => {
      response.end(
        JSON.stringify({
          skipped: true,
          auditDeleted: 0,
          errorDeleted: 0,
          batchSize: 1000,
          turnstileDeleted: 3,
          turnstileCleanupFailed: true
        })
      )
    })
    const result = await run(url)
    expect(result.code).toBe(1)
    expect(result.output).toContain('"turnstileDeleted":3')
    expect(result.output).toContain('"turnstileCleanupFailed":true')
  })

  it("exits zero when Turnstile cleanup succeeded and prints its count", async () => {
    const url = await listen((_request, response) => {
      response.end(
        JSON.stringify({
          skipped: true,
          auditDeleted: 0,
          errorDeleted: 0,
          batchSize: 1000,
          turnstileDeleted: 5,
          turnstileCleanupFailed: false
        })
      )
    })
    const result = await run(url)
    expect(result.code).toBe(0)
    expect(result.output).toContain('"turnstileDeleted":5')
  })

  it("rejects a cleanup URL whose path is not the expected internal endpoint (B Low)", async () => {
    let calls = 0
    const url = await listen((_request, response) => {
      calls += 1
      response.end(
        JSON.stringify({ skipped: true, auditDeleted: 0, errorDeleted: 0, batchSize: 1000 })
      )
    })
    // 同主機、其他路徑：Bearer token 不可被送到非預期的端點。
    const otherPath = url.replace("/api/internal/log-retention", "/api/other")
    const result = await run(otherPath)
    expect(result.code).toBe(1)
    expect(calls).toBe(0)
  })
})
