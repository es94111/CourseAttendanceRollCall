import { spawn } from "node:child_process"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterEach, describe, expect, it } from "vitest"

const token = "test-only-retention-token-at-least-thirty-two-characters"
let server: Server | undefined

function run(url: string, secret = token, extraEnv: Record<string, string> = {}) {
  return new Promise<{ code: number | null; output: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ["scripts/log-retention-cron.mjs"], {
      env: { ...process.env, ...extraEnv, LOG_RETENTION_URL: url, LOG_RETENTION_TOKEN: secret },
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
})
