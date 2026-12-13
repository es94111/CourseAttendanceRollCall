import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  checkConnectionAccess: vi.fn(),
  expireSessionIfNeeded: vi.fn(),
  recordErrorEvent: vi.fn(async (_event: Record<string, unknown>) => undefined),
  prisma: {
    attendanceSession: { findUnique: vi.fn() },
    student: { findFirst: vi.fn() },
    attendanceRecord: { findUnique: vi.fn() }
  }
}))

vi.mock("@/lib/auth", () => ({ auth: mocks.auth }))
vi.mock("@/lib/connection-access", () => ({
  checkConnectionAccess: mocks.checkConnectionAccess
}))
vi.mock("@/lib/session-expiry", () => ({ expireSessionIfNeeded: mocks.expireSessionIfNeeded }))
vi.mock("@/lib/error-events", () => ({ recordErrorEvent: mocks.recordErrorEvent }))
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }))
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }))
vi.mock("@/lib/request-security", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/request-security")>()),
  hasTrustedRequestOrigin: () => true
}))

import { GET, resetCheckinSessionRateLimitForTests } from "@/app/api/checkin/sessions/[id]/route"

// 此端點未登入即可呼叫，id 由用戶端任意指定；確認畸形 id 不會打到資料庫，
// 以及錯誤紀錄都帶有來源，受每個來源的額度約束。

function get(id: string) {
  return GET(new Request("http://localhost:3000/api/checkin/sessions/x"), {
    params: Promise.resolve({ id })
  })
}

beforeEach(() => {
  // resetAllMocks 連同各案例設定的回傳值一起清掉，案例之間才不會互相影響。
  vi.resetAllMocks()
  resetCheckinSessionRateLimitForTests()
  mocks.expireSessionIfNeeded.mockResolvedValue(undefined)
  mocks.checkConnectionAccess.mockResolvedValue({
    allowed: true,
    reason: null,
    rule: null,
    identity: { ipAddress: "203.0.113.10", ipCountry: "TW", userAgent: "vitest" }
  })
  mocks.auth.mockResolvedValue(null)
})

describe("GET /api/checkin/sessions/[id]", () => {
  it.each([
    ["a NUL byte", "\u0000"],
    ["a control character", "abc\ndef"],
    ["a path-like value", "../../etc/passwd"],
    ["an overlong value", "a".repeat(65)],
    ["an empty value", ""]
  ])("treats %s as an unknown session without querying the database", async (_label, id) => {
    const response = await get(id)

    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toMatchObject({ code: "SESSION_NOT_FOUND" })
    expect(mocks.expireSessionIfNeeded).not.toHaveBeenCalled()
    expect(mocks.prisma.attendanceSession.findUnique).not.toHaveBeenCalled()
    // 畸形 id 不會被寫進錯誤紀錄的路徑或場次欄位。
    const event = mocks.recordErrorEvent.mock.calls[0][0]
    expect(event.path).toBe("/api/checkin/sessions/[id]")
    expect(event.sessionId).toBeUndefined()
    expect(event.ipAddress).toBe("203.0.113.10")
  })

  it("returns 404 for a well-formed id that does not exist", async () => {
    mocks.prisma.attendanceSession.findUnique.mockResolvedValue(null)

    const response = await get("cm4abc123def456ghi789jkl0")

    expect(response.status).toBe(404)
    expect(mocks.prisma.attendanceSession.findUnique).toHaveBeenCalledTimes(1)
    expect(mocks.recordErrorEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "SESSION_NOT_FOUND",
        sessionId: "cm4abc123def456ghi789jkl0",
        ipAddress: "203.0.113.10"
      })
    )
  })

  it("attributes an internal error to the request source", async () => {
    mocks.expireSessionIfNeeded.mockRejectedValue(new Error("db down"))

    const response = await get("cm4abc123def456ghi789jkl0")

    expect(response.status).toBe(500)
    // 帶有來源 IP，才會計入「每個來源」的額度，而不是只用所有流程共用的額度。
    expect(mocks.recordErrorEvent).toHaveBeenCalledWith(
      expect.objectContaining({ code: "INTERNAL_ERROR", ipAddress: "203.0.113.10" })
    )
  })

  it("still reports a blocked connection before looking at the id", async () => {
    mocks.checkConnectionAccess.mockResolvedValue({
      allowed: false,
      reason: "此連線來源不在允許清單內",
      rule: null,
      identity: { ipAddress: "198.51.100.7", ipCountry: "US", userAgent: "vitest" }
    })

    const response = await get("\u0000")

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toMatchObject({ code: "CONNECTION_BLOCKED" })
  })
})

describe("GET /api/checkin/sessions/[id] — rate limit key (E-B1 / M9)", () => {
  it("a flood of fake session ids from one source does not lock out a new source", async () => {
    // 限流 key 只用來源網路：單一來源送再多假 sessionId 也只耗用同一個
    // 來源的額度，不會塞滿限流表；合法的新來源仍可通過。
    let calls = 0
    mocks.checkConnectionAccess.mockImplementation(async () => {
      calls += 1
      const attacker = calls <= 130
      return {
        allowed: true,
        reason: null,
        rule: null,
        identity: {
          ipAddress: attacker ? "203.0.113.99" : "198.51.100.99",
          ipCountry: attacker ? "TW" : "US",
          userAgent: "vitest"
        }
      }
    })
    mocks.prisma.attendanceSession.findUnique.mockResolvedValue(null)

    const statuses: number[] = []
    for (let i = 0; i < 130; i++) {
      const response = await get(`fake-session-${i}`)
      statuses.push(response.status)
    }
    // 同一來源 120 次後被限流（404 → 429），但限流表沒有被假 sessionId 塞滿。
    expect(statuses.slice(0, 120).every((status) => status === 404)).toBe(true)
    expect(statuses.slice(120).every((status) => status === 429)).toBe(true)

    // 換一個來源、查一個真實場次：不應被攻擊者的洪水波及。
    mocks.prisma.attendanceSession.findUnique.mockResolvedValue({
      id: "real-session",
      course: { name: "測試課程" },
      status: "active",
      officialStartTime: new Date()
    })
    const legit = await get("real-session")
    expect(legit.status).toBe(200)
  })
})
