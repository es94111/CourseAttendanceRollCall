import { beforeEach, describe, expect, it, vi } from "vitest"

// src/lib/api.ts 是幾乎所有 API Route 共用的入口（error／requireUser／requireAdmin／
// handleRouteError），這裡著重驗證兩件事：
// 1. 每個錯誤回應都帶有穩定的 code 欄位。
// 2. 絕不能把連線封鎖的內部原因（可能提及環境變數名稱或命中的規則內容）、
//    伺服器內部錯誤訊息等「不應出現在使用者畫面」的文字，外流到回應 body。

const prismaMock = vi.hoisted(() => ({
  errorEvent: { create: vi.fn(async () => ({})) }
}))
const authMock = vi.hoisted(() => vi.fn())
const checkConnectionAccessMock = vi.hoisted(() => vi.fn())

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))
vi.mock("@/lib/auth", () => ({ auth: authMock }))
vi.mock("@/lib/connection-access", () => ({
  checkConnectionAccess: checkConnectionAccessMock
}))
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ origin: "http://localhost:3000" }))
}))

import type { NextResponse } from "next/server"
import { error, handleRouteError, requireUser } from "@/lib/api"

// requireUser() 的回傳型別是「{ response } 或 { user }」的聯合型別，兩個分支互不
// 共用欄位，TS 的 in 窄化在多個 return 語句推論出的型別上不一定能跨陳述式保留；
// 直接型別斷言比引入額外的型別守衛函式更直接。
function expectResponse(result: Awaited<ReturnType<typeof requireUser>>): NextResponse {
  expect("response" in result).toBe(true)
  return (result as { response: NextResponse }).response
}

beforeEach(() => {
  vi.clearAllMocks()
  checkConnectionAccessMock.mockResolvedValue({
    allowed: true,
    reason: null,
    rule: null,
    identity: { ipAddress: null, ipCountry: null, userAgent: null }
  })
})

describe("error()", () => {
  it("includes a stable code in the response body without leaking the context/detail object", () => {
    const response = error("測試錯誤", 404, {
      code: "SESSION_NOT_FOUND",
      sessionId: "session-1",
      detail: { secretInternalThing: "should-not-leak" }
    })

    expect(response.status).toBe(404)
    return response.json().then((body) => {
      expect(body).toEqual({ error: "測試錯誤", code: "SESSION_NOT_FOUND" })
      expect(JSON.stringify(body)).not.toContain("secretInternalThing")
      expect(JSON.stringify(body)).not.toContain("session-1")
    })
  })

  it("derives a default code from the HTTP status when none is given", async () => {
    const response = error("找不到", 404)
    const body = await response.json()
    expect(body.code).toBe("NOT_FOUND")
  })
})

describe("requireUser() — connection blocked", () => {
  it("returns a generic message and CONNECTION_BLOCKED code, never the internal reason", async () => {
    checkConnectionAccessMock.mockResolvedValue({
      allowed: false,
      reason:
        "無法識別此連線的來源 IP，無法套用連線來源規則，請檢查 TRUSTED_PROXY_MODE 與反向代理設定",
      rule: null,
      identity: { ipAddress: "203.0.113.5", ipCountry: "TW", userAgent: "test-agent" }
    })

    const result = await requireUser()
    const response = expectResponse(result)

    expect(response.status).toBe(403)
    const body = await response.json()
    expect(body.code).toBe("CONNECTION_BLOCKED")
    expect(body.error).toBe("此連線來源已被系統封鎖，請聯絡課程管理員")
    expect(body.error).not.toContain("TRUSTED_PROXY_MODE")
    // 真正原因只允許寫進 ErrorEvent 的 context（管理後台限定）。
    expect(prismaMock.errorEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          code: "CONNECTION_BLOCKED",
          context: expect.objectContaining({
            internalReason: expect.stringContaining("TRUSTED_PROXY_MODE")
          })
        })
      })
    )
  })

  it("returns AUTH_REQUIRED when there is no session", async () => {
    authMock.mockResolvedValue(null)

    const result = await requireUser()
    const response = expectResponse(result)

    expect(response.status).toBe(401)
    const body = await response.json()
    expect(body.code).toBe("AUTH_REQUIRED")
  })
})

describe("handleRouteError()", () => {
  it("never returns the real internal exception message to the caller", async () => {
    const response = handleRouteError(new Error("Prisma: column users.secret_token missing"))

    expect(response.status).toBe(500)
    const body = await response.json()
    expect(body.code).toBe("INTERNAL_ERROR")
    expect(body.error).toBe("伺服器內部錯誤")
    expect(JSON.stringify(body)).not.toContain("secret_token")
  })
})
