import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  recheckAdminRole: vi.fn(async () => true),
  processRagicSyncJobs: vi.fn(),
  writeRagicManualResyncAudit: vi.fn(),
  isRagicEnabled: vi.fn()
}))

vi.mock("@/lib/api", () => ({
  requireAdmin: mocks.requireAdmin,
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
vi.mock("@/lib/admin-users", () => ({ recheckAdminRole: mocks.recheckAdminRole }))
vi.mock("@/lib/ragic-sync", () => ({
  processRagicSyncJobs: mocks.processRagicSyncJobs,
  writeRagicManualResyncAudit: mocks.writeRagicManualResyncAudit
}))

import { POST } from "@/app/api/admin/ragic/run/route"

async function callRun() {
  const response = await POST()
  expect(response).toBeDefined()
  return response as Response
}

const originalEnvironment = new Map<string, string | undefined>()

beforeEach(() => {
  vi.clearAllMocks()
  for (const name of ["RAGIC_ENABLED", "RAGIC_WORKER_BATCH_SIZE"]) {
    originalEnvironment.set(name, process.env[name])
  }
  process.env.RAGIC_ENABLED = "true"
  process.env.RAGIC_WORKER_BATCH_SIZE = "25"
  mocks.requireAdmin.mockResolvedValue({
    user: { id: "admin-1", email: "admin@example.edu", role: "admin" }
  })
  mocks.recheckAdminRole.mockResolvedValue(true)
  mocks.isRagicEnabled.mockReturnValue(true)
  mocks.processRagicSyncJobs.mockResolvedValue({
    queued: 3,
    processed: 25,
    succeeded: 24,
    failed: 1
  })
  mocks.writeRagicManualResyncAudit.mockResolvedValue(null)
})

afterEach(() => {
  for (const [name, value] of originalEnvironment) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  originalEnvironment.clear()
})

describe("POST /api/admin/ragic/run", () => {
  it("refuses callers without an admin session", async () => {
    mocks.requireAdmin.mockResolvedValue({
      response: new Response(JSON.stringify({ error: "未授權" }), { status: 401 })
    })

    const response = await callRun()

    expect(response.status).toBe(401)
    expect(mocks.processRagicSyncJobs).not.toHaveBeenCalled()
  })

  it("refuses to run when the requester is no longer an admin (E L3)", async () => {
    mocks.recheckAdminRole.mockResolvedValue(false)

    const response = await callRun()

    expect(response.status).toBe(403)
    expect(mocks.processRagicSyncJobs).not.toHaveBeenCalled()
    expect(mocks.writeRagicManualResyncAudit).not.toHaveBeenCalled()
  })

  it("processes exactly one bounded batch and reports the summary", async () => {
    const response = await callRun()

    expect(response.status).toBe(200)
    expect(mocks.processRagicSyncJobs).toHaveBeenCalledWith({}, { limit: 25 })
    expect(await response.json()).toEqual({
      message: "Ragic 立即同步完成",
      summary: { processed: 25, succeeded: 24, failed: 1 }
    })
    expect(mocks.writeRagicManualResyncAudit).toHaveBeenCalledWith({
      actorId: "admin-1",
      actorEmail: "admin@example.edu",
      target: { scope: "immediate", processed: 25, succeeded: 24, failed: 1 }
    })
  })

  it("reports an empty queue without an error", async () => {
    mocks.processRagicSyncJobs.mockResolvedValue({
      queued: 0,
      processed: 0,
      succeeded: 0,
      failed: 0
    })

    const response = await callRun()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      message: "目前沒有待同步資料",
      summary: { processed: 0, succeeded: 0, failed: 0 }
    })
  })

  it("does not process jobs when Ragic is disabled", async () => {
    mocks.isRagicEnabled.mockReturnValue(false)

    const response = await callRun()

    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: "Ragic 尚未啟用" })
    expect(mocks.processRagicSyncJobs).not.toHaveBeenCalled()
    expect(mocks.writeRagicManualResyncAudit).not.toHaveBeenCalled()
  })

  it("shares the worker batch size and clamps it into 1..100", async () => {
    process.env.RAGIC_WORKER_BATCH_SIZE = "5000"
    await callRun()
    expect(mocks.processRagicSyncJobs).toHaveBeenLastCalledWith({}, { limit: 100 })

    process.env.RAGIC_WORKER_BATCH_SIZE = "   "
    await callRun()
    expect(mocks.processRagicSyncJobs).toHaveBeenLastCalledWith({}, { limit: 25 })
  })
})
