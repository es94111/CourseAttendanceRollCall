import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  processRagicSyncJobs: vi.fn(),
  isRagicEnabled: vi.fn()
}))

vi.mock("@/lib/api", () => ({
  error: (message: string, status = 400) =>
    new Response(JSON.stringify({ error: message }), {
      status,
      headers: { "content-type": "application/json" }
    }),
  handleRouteError: () =>
    new Response(JSON.stringify({ error: "伺服器內部錯誤" }), {
      status: 500,
      headers: { "content-type": "application/json" }
    }),
  json: (data: unknown, init?: ResponseInit) =>
    new Response(JSON.stringify(data), {
      ...init,
      headers: { "content-type": "application/json", ...(init?.headers ?? {}) }
    })
}))
vi.mock("@/lib/ragic", () => ({ isRagicEnabled: mocks.isRagicEnabled }))
vi.mock("@/lib/ragic-sync", () => ({
  processRagicSyncJobs: mocks.processRagicSyncJobs
}))

import { POST } from "@/app/api/internal/ragic/worker/route"

const originalEnvironment = new Map<string, string | undefined>()

beforeEach(() => {
  vi.clearAllMocks()
  for (const name of ["RAGIC_ENABLED", "RAGIC_WORKER_TOKEN", "RAGIC_WORKER_BATCH_SIZE"]) {
    originalEnvironment.set(name, process.env[name])
  }
  process.env.RAGIC_ENABLED = "true"
  process.env.RAGIC_WORKER_TOKEN = "test-ragic-worker-token-with-at-least-32-chars"
  process.env.RAGIC_WORKER_BATCH_SIZE = "25"
  mocks.isRagicEnabled.mockReturnValue(true)
  mocks.processRagicSyncJobs.mockResolvedValue({
    queued: 2,
    processed: 2,
    succeeded: 2,
    failed: 0
  })
})

afterEach(() => {
  for (const [name, value] of originalEnvironment) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  originalEnvironment.clear()
})

describe("Ragic worker route", () => {
  it("rejects requests without the worker token", async () => {
    const response = await POST(new Request("https://example.test/api/internal/ragic/worker"))

    expect(response.status).toBe(401)
    expect(mocks.processRagicSyncJobs).not.toHaveBeenCalled()
  })

  it("returns 503 for the .env.example placeholder token, even with the exact value", async () => {
    process.env.RAGIC_WORKER_TOKEN = "replace-with-random-ragic-worker-token"
    const response = await POST(
      new Request("https://example.test/api/internal/ragic/worker", {
        method: "POST",
        headers: { authorization: "Bearer replace-with-random-ragic-worker-token" }
      })
    )

    expect(response.status).toBe(503)
    expect(mocks.processRagicSyncJobs).not.toHaveBeenCalled()
  })

  it("returns 503 instead of running when the configured token is shorter than 32 bytes", async () => {
    process.env.RAGIC_WORKER_TOKEN = "too-short"
    const response = await POST(
      new Request("https://example.test/api/internal/ragic/worker", {
        method: "POST",
        headers: { authorization: "Bearer too-short" }
      })
    )

    expect(response.status).toBe(503)
    expect(mocks.processRagicSyncJobs).not.toHaveBeenCalled()
  })

  it("processes one bounded batch with the worker token", async () => {
    const response = await POST(
      new Request("https://example.test/api/internal/ragic/worker", {
        method: "POST",
        headers: { authorization: `Bearer ${process.env.RAGIC_WORKER_TOKEN}` }
      })
    )

    expect(response.status).toBe(200)
    expect(mocks.processRagicSyncJobs).toHaveBeenCalledWith({}, { limit: 25 })
    expect(await response.json()).toEqual({
      enabled: true,
      summary: { queued: 2, processed: 2, succeeded: 2, failed: 0 }
    })
  })

  it("does not process jobs when Ragic is disabled", async () => {
    mocks.isRagicEnabled.mockReturnValue(false)

    const response = await POST(
      new Request("https://example.test/api/internal/ragic/worker", {
        method: "POST",
        headers: { authorization: `Bearer ${process.env.RAGIC_WORKER_TOKEN}` }
      })
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      enabled: false,
      message: "Ragic 未啟用，沒有執行同步"
    })
    expect(mocks.processRagicSyncJobs).not.toHaveBeenCalled()
  })
  it("falls back to the default batch size when RAGIC_WORKER_BATCH_SIZE is blank", async () => {
    process.env.RAGIC_WORKER_BATCH_SIZE = "   "

    const response = await POST(
      new Request("https://example.test/api/internal/ragic/worker", {
        method: "POST",
        headers: { authorization: `Bearer ${process.env.RAGIC_WORKER_TOKEN}` }
      })
    )

    expect(response.status).toBe(200)
    expect(mocks.processRagicSyncJobs).toHaveBeenCalledWith({}, { limit: 25 })
  })

  it("clamps an out-of-range batch size into 1..100", async () => {
    process.env.RAGIC_WORKER_BATCH_SIZE = "5000"

    await POST(
      new Request("https://example.test/api/internal/ragic/worker", {
        method: "POST",
        headers: { authorization: `Bearer ${process.env.RAGIC_WORKER_TOKEN}` }
      })
    )

    expect(mocks.processRagicSyncJobs).toHaveBeenCalledWith({}, { limit: 100 })
  })
})
