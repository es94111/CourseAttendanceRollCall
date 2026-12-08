import { beforeEach, describe, expect, it, vi } from "vitest"

const prismaMock = vi.hoisted(() => ({
  errorEvent: { create: vi.fn() }
}))
const loggerMock = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn() }))

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))
vi.mock("@/lib/logger", () => ({ logger: loggerMock }))

import { recordErrorEvent, resetErrorEventThrottle } from "@/lib/error-events"

beforeEach(() => {
  vi.clearAllMocks()
  resetErrorEventThrottle()
})

describe("recordErrorEvent", () => {
  it("writes a row with the severity resolved from the error code catalog", async () => {
    prismaMock.errorEvent.create.mockResolvedValue({ id: "evt-1" })

    await recordErrorEvent({
      code: "SESSION_CLOSED",
      httpStatus: 403,
      message: "Session 已關閉",
      sessionId: "session-1",
      studentId: "student-1",
      detail: { sessionStatus: "closed" }
    })

    expect(prismaMock.errorEvent.create).toHaveBeenCalledTimes(1)
    const payload = prismaMock.errorEvent.create.mock.calls[0][0].data
    expect(payload).toMatchObject({
      code: "SESSION_CLOSED",
      // SESSION_CLOSED 在目錄中定義為 info，確保寫入時套用目錄嚴重性而非呼叫端猜測值。
      severity: "info",
      httpStatus: 403,
      message: "Session 已關閉",
      sessionId: "session-1",
      studentId: "student-1",
      context: { sessionStatus: "closed" }
    })
  })

  it("omits context when no detail is provided", async () => {
    prismaMock.errorEvent.create.mockResolvedValue({ id: "evt-2" })

    await recordErrorEvent({ code: "NOT_FOUND", httpStatus: 404, message: "找不到資源" })

    const payload = prismaMock.errorEvent.create.mock.calls[0][0].data
    expect(payload.context).toBeUndefined()
  })

  it("swallows database failures so callers never see a rejected promise", async () => {
    prismaMock.errorEvent.create.mockRejectedValue(new Error("db down"))

    await expect(
      recordErrorEvent({ code: "INTERNAL_ERROR", httpStatus: 500, message: "伺服器內部錯誤" })
    ).resolves.toBeUndefined()

    expect(loggerMock.error).toHaveBeenCalledWith(
      "error_event_log_failed",
      expect.objectContaining({ code: "INTERNAL_ERROR" })
    )
  })

  it("caps events that cannot be attributed to a signed-in account", async () => {
    prismaMock.errorEvent.create.mockResolvedValue({ id: "evt" })

    // 未登入即可觸發的錯誤共用每分鐘預算：超過後不再寫入資料庫，避免被灌大資料表。
    for (let i = 0; i < 130; i++) {
      await recordErrorEvent({ code: "AUTH_REQUIRED", httpStatus: 401, message: "請先登入" })
    }

    expect(prismaMock.errorEvent.create).toHaveBeenCalledTimes(120)
    // 略過只留一行告警，不會每筆都寫日誌。
    expect(loggerMock.warn).toHaveBeenCalledTimes(1)
    expect(loggerMock.warn).toHaveBeenCalledWith(
      "error_event_throttled",
      expect.objectContaining({ code: "AUTH_REQUIRED" })
    )
  })

  it("budgets each error code separately", async () => {
    prismaMock.errorEvent.create.mockResolvedValue({ id: "evt" })

    for (let i = 0; i < 125; i++) {
      await recordErrorEvent({ code: "AUTH_REQUIRED", httpStatus: 401, message: "請先登入" })
    }
    await recordErrorEvent({ code: "SESSION_NOT_FOUND", httpStatus: 404, message: "不存在" })

    // AUTH_REQUIRED 用盡預算不影響其他代碼的紀錄。
    expect(prismaMock.errorEvent.create).toHaveBeenCalledTimes(121)
  })

  it("never drops events attributed to a signed-in account", async () => {
    prismaMock.errorEvent.create.mockResolvedValue({ id: "evt" })

    for (let i = 0; i < 130; i++) {
      await recordErrorEvent({
        code: "TOKEN_INVALID",
        httpStatus: 400,
        message: "點名連結已失效",
        userId: "user-1"
      })
    }

    expect(prismaMock.errorEvent.create).toHaveBeenCalledTimes(130)
    expect(loggerMock.warn).not.toHaveBeenCalled()
  })
})
