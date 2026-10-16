import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ purge: vi.fn() }))
vi.mock("@/lib/log-retention", () => ({ purgeExpiredLogs: mocks.purge }))

import { POST } from "@/app/api/internal/log-retention/route"

const token = "test-retention-token-at-least-thirty-two-characters"

function request(authorization?: string) {
  return new Request("https://example.test/api/internal/log-retention", {
    method: "POST",
    headers: authorization ? { authorization } : {}
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv("LOG_RETENTION_TOKEN", token)
  mocks.purge.mockResolvedValue({
    skipped: false,
    auditDeleted: 2,
    errorDeleted: 4,
    batchSize: 1000
  })
})

afterEach(() => vi.unstubAllEnvs())

describe("log retention endpoint", () => {
  it.each([undefined, "Bearer wrong-token", token, `Basic ${token}`, `Bearer ${token}x`])(
    "rejects invalid authorization: %s",
    async (authorization) => {
      const response = await POST(request(authorization))
      expect(response.status).toBe(401)
      expect(mocks.purge).not.toHaveBeenCalled()
    }
  )

  it.each(["", "short"])(
    "fails closed when its dedicated secret is invalid: %s",
    async (secret) => {
      vi.stubEnv("LOG_RETENTION_TOKEN", secret)
      expect((await POST(request(`Bearer ${secret}`))).status).toBe(503)
      expect(mocks.purge).not.toHaveBeenCalled()
    }
  )

  it("runs exactly one batch with a valid token and prevents response caching", async () => {
    const response = await POST(request(`Bearer ${token}`))
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(mocks.purge).toHaveBeenCalledExactlyOnceWith()
    expect(await response.json()).toEqual({
      skipped: false,
      auditDeleted: 2,
      errorDeleted: 4,
      batchSize: 1000
    })
  })

  it("does not leak database errors or worker credentials", async () => {
    mocks.purge.mockRejectedValue(new Error(`database down ${token}`))
    const response = await POST(request(`Bearer ${token}`))
    expect(response.status).toBe(500)
    const body = await response.text()
    expect(body).not.toContain(token)
    expect(body).not.toContain("database down")
  })
})
