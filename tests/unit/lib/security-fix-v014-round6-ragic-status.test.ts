import { beforeEach, describe, expect, it, vi } from "vitest"

// 第六輪 E Low-3：GET /api/admin/ragic/status 的讀數改走交易內重查角色，
// 與 GET /api/users/[id]/sessions 一致。單獨成檔：本檔 mock 掉
// @/lib/ragic（Ragic 未啟用、容量查詢不打外部），與 security-fix-v014-round6.test.ts
// 裡直接測 getRagicConfig 的案例不能共存於同一 mock 作用域。

import { GET } from "@/app/api/admin/ragic/status/route"
import { ApiRouteError } from "@/lib/api"

const txRagicSyncJob = vi.hoisted(() => ({
  groupBy: vi.fn(async () => [{ status: "failed", _count: { _all: 2 } }]),
  findFirst: vi.fn(async () => ({ syncedAt: new Date("2026-12-01T00:00:00.000Z") })),
  findMany: vi.fn(async () => [])
}))
const adminTransaction = vi.hoisted(() => ({
  withAdminUserTransaction: vi.fn(
    async (_actorId: string, run: (tx: unknown) => Promise<unknown>) =>
      run({ ragicSyncJob: txRagicSyncJob })
  )
}))

vi.mock("@/lib/admin-users", () => adminTransaction)
vi.mock("@/lib/auth", () => ({
  auth: vi.fn(async () => null),
  signIn: vi.fn(),
  signOut: vi.fn()
}))
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ origin: "http://localhost:3000" }))
}))
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    requireAdmin: vi.fn(async () => ({
      user: { id: "admin-1", email: "admin@example.test", role: "admin" }
    }))
  }
})
vi.mock("@/lib/ragic", () => ({
  isRagicEnabled: () => false,
  isRagicWorkerConfigured: () => false,
  getRagicConfig: () => {
    throw new Error("not configured")
  },
  getRagicCapacity: vi.fn(),
  safeRagicErrorMessage: (cause: unknown) => String(cause)
}))

beforeEach(() => {
  vi.clearAllMocks()
})

// Next.js typed routes widen route handlers to `Response | void`; every case
// here must return a response, so assert at the boundary once.
function asResponse(response: Response | undefined): Response {
  expect(response).toBeDefined()
  return response as Response
}

describe("GET /api/admin/ragic/status — reads inside the admin transaction (E Low-3)", () => {
  it("re-checks the admin role inside a transaction before reading sync jobs", async () => {
    const response = asResponse(
      await GET(new Request("http://localhost:3000/api/admin/ragic/status"))
    )
    expect(response.status).toBe(200)
    expect(adminTransaction.withAdminUserTransaction).toHaveBeenCalledWith(
      "admin-1",
      expect.any(Function)
    )
    const body = await response.json()
    expect(body.counts).toEqual({ pending: 0, syncing: 0, success: 0, failed: 2 })
    expect(txRagicSyncJob.groupBy).toHaveBeenCalled()
    expect(txRagicSyncJob.findFirst).toHaveBeenCalled()
    expect(txRagicSyncJob.findMany).toHaveBeenCalled()
  })

  it("returns 403 when the in-transaction role re-check fails", async () => {
    adminTransaction.withAdminUserTransaction.mockRejectedValueOnce(
      new ApiRouteError("權限不足", 403)
    )
    const response = asResponse(
      await GET(new Request("http://localhost:3000/api/admin/ragic/status"))
    )
    expect(response.status).toBe(403)
    expect(txRagicSyncJob.groupBy).not.toHaveBeenCalled()
  })
})
