import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const prismaMock = vi.hoisted(() => ({
  errorEvent: { create: vi.fn() }
}))
const loggerMock = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn() }))

// 暫存佇列本身在 event-spool.test.ts 驗證；這裡只確認「每一筆事件不是即時寫入就是
// 進了佇列」，沒有任何一筆被略過。
const spoolMock = vi.hoisted(() => {
  let sequence = 0
  const enqueue = vi.fn((_queue: string, _row: { id: string }) => true)
  return {
    enqueueSpooledEvent: enqueue,
    // 與 enqueueSpooledEvent 連動：true → "ok"，false → "failed"。
    enqueueSpooledEventWithStatus: vi.fn((queue: string, row: { id: string }) =>
      enqueue(queue, row) ? "ok" : "failed"
    ),
    newEventIdentity: vi.fn(() => {
      sequence += 1
      return { id: `evt-${sequence}`, occurredAt: "2026-12-09T00:00:00.000Z" }
    })
  }
})

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))
vi.mock("@/lib/logger", () => ({ logger: loggerMock }))
// 只替換佇列與 id 產生；移除無法保存字元的處理沿用正式實作。
vi.mock("@/lib/event-spool", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/event-spool")>()),
  ...spoolMock
}))

import { recordErrorEvent, resetErrorEventThrottle } from "@/lib/error-events"

beforeEach(() => {
  vi.clearAllMocks()
  spoolMock.enqueueSpooledEvent.mockReturnValue(true)
  resetErrorEventThrottle()
})

afterEach(() => {
  vi.useRealTimers()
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

  it("writes the sanitized context when the event is saved immediately", async () => {
    prismaMock.errorEvent.create.mockResolvedValue({ id: "evt" })

    await recordErrorEvent({
      code: "INTERNAL_ERROR",
      httpStatus: 500,
      message: "伺服器內部錯誤",
      detail: { notes: [`before${String.fromCharCode(0)}after`] }
    })

    expect(prismaMock.errorEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ context: { notes: ["before�after"] } })
    })
  })

  it("queues the event for a later write when the database is unavailable", async () => {
    prismaMock.errorEvent.create.mockRejectedValue(new Error("db down"))

    await expect(
      recordErrorEvent({ code: "INTERNAL_ERROR", httpStatus: 500, message: "伺服器內部錯誤" })
    ).resolves.toBeUndefined()

    // 補寫用的是同一個 id，資料庫其實已寫入時也不會變成兩筆。
    const attempted = prismaMock.errorEvent.create.mock.calls[0][0].data
    expect(spoolMock.enqueueSpooledEvent).toHaveBeenCalledTimes(1)
    expect(spoolMock.enqueueSpooledEvent).toHaveBeenCalledWith(
      "error-event",
      expect.objectContaining({ id: attempted.id, code: "INTERNAL_ERROR", httpStatus: 500 })
    )
    expect(loggerMock.error).not.toHaveBeenCalled()
  })

  it("keeps the full event in the file log when neither the database nor the queue works", async () => {
    prismaMock.errorEvent.create.mockRejectedValue(new Error("db down"))
    spoolMock.enqueueSpooledEvent.mockReturnValue(false)

    await expect(
      recordErrorEvent({ code: "INTERNAL_ERROR", httpStatus: 500, message: "伺服器內部錯誤" })
    ).resolves.toBeUndefined()

    expect(loggerMock.error).toHaveBeenCalledWith(
      "error_event_log_failed",
      expect.objectContaining({
        code: "INTERNAL_ERROR",
        event: expect.objectContaining({ message: "伺服器內部錯誤", httpStatus: 500 })
      })
    )
  })

  it("writes directly when the queue cannot take an over-budget event", async () => {
    prismaMock.errorEvent.create.mockResolvedValue({ id: "evt" })
    spoolMock.enqueueSpooledEvent.mockReturnValue(false)

    for (let i = 0; i < 125; i++) {
      await recordErrorEvent({ code: "AUTH_REQUIRED", httpStatus: 401, message: "請先登入" })
    }

    // 佇列寫不進去時不能把事件當作已保存：超出額度的 5 筆退回即時寫入。
    expect(prismaMock.errorEvent.create).toHaveBeenCalledTimes(125)
  })

  it("defers events past the direct-write budget instead of dropping them", async () => {
    prismaMock.errorEvent.create.mockResolvedValue({ id: "evt" })

    // 未登入即可觸發的錯誤共用每分鐘的即時寫入額度：超過後改走分批寫入，
    // 每一筆仍然保存，只是不再是每個請求一次資料庫寫入。
    for (let i = 0; i < 130; i++) {
      await recordErrorEvent({
        code: "AUTH_REQUIRED",
        httpStatus: 401,
        message: "請先登入",
        path: "/api/courses"
      })
    }

    expect(prismaMock.errorEvent.create).toHaveBeenCalledTimes(120)
    expect(spoolMock.enqueueSpooledEvent).toHaveBeenCalledTimes(10)
    // 130 筆事件各有自己的 id：120 筆即時寫入、10 筆進佇列，沒有任何一筆消失。
    const directIds = prismaMock.errorEvent.create.mock.calls.map((call) => call[0].data.id)
    const queuedRows = spoolMock.enqueueSpooledEvent.mock.calls.map((call) => call[1])
    expect(new Set([...directIds, ...queuedRows.map((row) => row.id)]).size).toBe(130)
    expect(queuedRows[0]).toMatchObject({
      code: "AUTH_REQUIRED",
      severity: expect.any(String),
      httpStatus: 401,
      message: "請先登入",
      path: "/api/courses",
      occurredAt: expect.any(String)
    })
    // 即時寫入不指定建立時間，由資料庫決定。
    expect(prismaMock.errorEvent.create.mock.calls[0][0].data).not.toHaveProperty("createdAt")
    expect(prismaMock.errorEvent.create.mock.calls[0][0].data).not.toHaveProperty("occurredAt")
    // 改走分批寫入只留一行通知，不會每筆都寫日誌；通知帶有第一筆事件的情境。
    expect(loggerMock.warn).toHaveBeenCalledTimes(1)
    expect(loggerMock.warn).toHaveBeenCalledWith(
      "error_event_deferred",
      expect.objectContaining({
        code: "AUTH_REQUIRED",
        scope: "kind",
        limit: 120,
        message: "請先登入",
        path: "/api/courses"
      })
    )
  })

  it("keeps a flooded error kind from using up another kind with the same code", async () => {
    prismaMock.errorEvent.create.mockResolvedValue({ id: "evt" })

    // 未登入即可觸發的 405 與登入後的資料驗證失敗共用同一個代碼，而且多數呼叫端
    // 不會附上 userId；前者被灌爆時，後者仍要留得下紀錄。
    for (let i = 0; i < 200; i++) {
      await recordErrorEvent({
        code: "VALIDATION_ERROR",
        httpStatus: 405,
        message: "Method Not Allowed"
      })
    }
    expect(prismaMock.errorEvent.create).toHaveBeenCalledTimes(120)

    await recordErrorEvent({ code: "VALIDATION_ERROR", httpStatus: 400, message: "資料格式錯誤" })
    expect(prismaMock.errorEvent.create).toHaveBeenCalledTimes(121)
  })

  it("treats numbers inside a message as the same error kind", async () => {
    prismaMock.errorEvent.create.mockResolvedValue({ id: "evt" })

    for (let i = 0; i < 130; i++) {
      await recordErrorEvent({
        code: "VALIDATION_ERROR",
        httpStatus: 413,
        message: `JSON 資料不得超過 ${1000 + i} bytes`
      })
    }

    // 訊息裡的數字不同不會各自拿到一份額度。
    expect(prismaMock.errorEvent.create).toHaveBeenCalledTimes(120)
  })

  it("limits how much of the shared budget a single source can take", async () => {
    prismaMock.errorEvent.create.mockResolvedValue({ id: "evt" })
    const blocked = (ipAddress: string) =>
      recordErrorEvent({
        code: "CONNECTION_BLOCKED",
        httpStatus: 403,
        message: "此連線來源已被系統封鎖，請聯絡課程管理員",
        ipAddress
      })

    for (let i = 0; i < 50; i++) await blocked("203.0.113.10")
    // 單一來源每分鐘最多 20 筆即時寫入，其餘 30 筆進佇列。
    expect(prismaMock.errorEvent.create).toHaveBeenCalledTimes(20)
    expect(spoolMock.enqueueSpooledEvent).toHaveBeenCalledTimes(30)
    expect(loggerMock.warn).toHaveBeenCalledWith(
      "error_event_deferred",
      expect.objectContaining({ scope: "source", ipAddress: "203.0.113.10" })
    )

    // 其他來源被封鎖時仍留得下紀錄。
    await blocked("198.51.100.7")
    expect(prismaMock.errorEvent.create).toHaveBeenCalledTimes(21)

    // IPv6 在同一個 /64 內輪替位址仍算同一個來源。
    for (let i = 0; i < 50; i++) await blocked(`2001:db8:1:2::${(i + 1).toString(16)}`)
    expect(prismaMock.errorEvent.create).toHaveBeenCalledTimes(41)
  })

  it("still bounds the kind when one flood rotates through many sources", async () => {
    prismaMock.errorEvent.create.mockResolvedValue({ id: "evt" })

    for (let i = 0; i < 200; i++) {
      await recordErrorEvent({
        code: "CONNECTION_BLOCKED",
        httpStatus: 403,
        message: "此連線來源已被系統封鎖，請聯絡課程管理員",
        ipAddress: `198.51.${Math.floor(i / 250)}.${i % 250}`
      })
    }

    expect(prismaMock.errorEvent.create).toHaveBeenCalledTimes(120)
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

  it("does not spend a source's allowance on events the shared budget rejects", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    prismaMock.errorEvent.create.mockResolvedValue({ id: "evt" })
    const blocked = (ipAddress: string) =>
      recordErrorEvent({
        code: "CONNECTION_BLOCKED",
        httpStatus: 403,
        message: "此連線來源已被系統封鎖，請聯絡課程管理員",
        ipAddress
      })

    // 120 個不同來源用完這種錯誤的共用額度。
    for (let i = 0; i < 120; i++) await blocked(`198.51.100.${i}`)
    expect(prismaMock.errorEvent.create).toHaveBeenCalledTimes(120)

    // 共用額度已滿時，另一個來源送出的 20 筆全被略過……
    vi.setSystemTime(1_000)
    for (let i = 0; i < 20; i++) await blocked("203.0.113.10")
    expect(prismaMock.errorEvent.create).toHaveBeenCalledTimes(120)

    // ……但不算在它自己的每來源額度裡：共用視窗一重置（此時若剛才有計數，
    // 它自己的視窗要到 61 秒才過期），它的下一筆就留得下來。
    vi.setSystemTime(60_500)
    await blocked("203.0.113.10")
    expect(prismaMock.errorEvent.create).toHaveBeenCalledTimes(121)
  })

  it("falls back to the shared budget when the per-source table is full", async () => {
    prismaMock.errorEvent.create.mockResolvedValue({ id: "evt" })
    const blocked = (kind: number, ipAddress: string) =>
      recordErrorEvent({
        code: "CONNECTION_BLOCKED",
        httpStatus: 403,
        message: `封鎖原因 ${String.fromCharCode(65 + kind)}`,
        ipAddress
      })

    // 5,000 個不同來源把每來源的 key 表塞滿；分散到 50 種訊息，避免先撞到共用上限。
    for (let i = 0; i < 5_000; i++) {
      await blocked(Math.floor(i / 100), `10.${Math.floor(i / 250)}.0.${i % 250}`)
    }
    expect(prismaMock.errorEvent.create).toHaveBeenCalledTimes(5_000)

    // 表滿之後的新來源不會被一律丟棄，仍可使用該種錯誤的共用額度。
    await blocked(51, "203.0.113.10")
    expect(prismaMock.errorEvent.create).toHaveBeenCalledTimes(5_001)
  })

  it("bounds repeated events from one signed-in account", async () => {
    prismaMock.errorEvent.create.mockResolvedValue({ id: "evt" })
    const rateLimited = (userId: string) =>
      recordErrorEvent({
        code: "RATE_LIMITED",
        httpStatus: 429,
        message: "點名嘗試過於頻繁，請稍後再試",
        userId
      })

    // 被限流後繼續重送的帳號，每種錯誤每分鐘最多 30 筆即時寫入，其餘 100 筆進佇列。
    for (let i = 0; i < 130; i++) await rateLimited("user-1")
    expect(prismaMock.errorEvent.create).toHaveBeenCalledTimes(30)
    expect(spoolMock.enqueueSpooledEvent).toHaveBeenCalledTimes(100)
    expect(loggerMock.warn).toHaveBeenCalledTimes(1)
    expect(loggerMock.warn).toHaveBeenCalledWith(
      "error_event_deferred",
      expect.objectContaining({ code: "RATE_LIMITED", scope: "account", userId: "user-1" })
    )

    // 其他帳號、同一帳號的其他錯誤代碼都不受影響。
    await rateLimited("user-2")
    await recordErrorEvent({
      code: "TOKEN_INVALID",
      httpStatus: 400,
      message: "點名連結已失效",
      userId: "user-1"
    })
    expect(prismaMock.errorEvent.create).toHaveBeenCalledTimes(32)
  })

  it("keeps account events and anonymous events in separate budgets", async () => {
    prismaMock.errorEvent.create.mockResolvedValue({ id: "evt" })

    for (let i = 0; i < 200; i++) {
      await recordErrorEvent({ code: "FORBIDDEN", httpStatus: 403, message: "請求來源驗證失敗" })
    }
    expect(prismaMock.errorEvent.create).toHaveBeenCalledTimes(120)

    // 未登入流量把 FORBIDDEN 灌滿後，登入帳號的 FORBIDDEN 仍會留下紀錄。
    await recordErrorEvent({
      code: "FORBIDDEN",
      httpStatus: 403,
      message: "權限不足",
      userId: "user-1"
    })
    expect(prismaMock.errorEvent.create).toHaveBeenCalledTimes(121)
  })
})
