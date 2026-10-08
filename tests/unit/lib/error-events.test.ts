import { beforeEach, describe, expect, it, vi } from "vitest"

const prismaMock = vi.hoisted(() => ({
  errorEvent: { create: vi.fn() }
}))
const loggerMock = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn() }))

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))
vi.mock("@/lib/logger", () => ({ logger: loggerMock }))

import { recordErrorEvent } from "@/lib/error-events"

beforeEach(() => {
  vi.clearAllMocks()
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
})
