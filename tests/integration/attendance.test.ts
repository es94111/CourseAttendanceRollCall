import { beforeEach, describe, expect, it, vi } from "vitest"
import { POST } from "@/app/api/attendance/route"
import { evaluateConnectionAccess } from "@/lib/connection-access"
import { resetErrorEventThrottle } from "@/lib/error-events"
import { generateToken } from "@/lib/hmac"
import { resetRateLimits } from "@/lib/rate-limit"
import { getClientIpMetadata } from "@/lib/request-ip"

// Route-level integration tests for the check-in critical path.
// The Prisma client and external integrations are mocked at the module
// boundary; the route handler, HMAC verification, expiry check, validation
// schemas and late-judgment domain rule all run for real.

const prismaMock = vi.hoisted(() => ({
  attendanceSession: {
    findUnique: vi.fn(),
    update: vi.fn()
  },
  student: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    updateMany: vi.fn()
  },
  courseEnrollment: {
    findUnique: vi.fn()
  },
  attendanceRecord: {
    findUnique: vi.fn(),
    create: vi.fn(),
    count: vi.fn()
  },
  systemSetting: {
    findUnique: vi.fn()
  },
  auditLog: {
    create: vi.fn(async (_args: unknown) => ({}))
  },
  qrTokenUse: {
    create: vi.fn(async () => ({})),
    findUnique: vi.fn(async () => null)
  },
  errorEvent: {
    create: vi.fn(async () => ({}))
  },
  $queryRaw: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  $transaction: vi.fn((...args: unknown[]): Promise<unknown> => Promise.resolve(args))
}))

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))
// 超出即時寫入額度的錯誤事件改走暫存佇列（佇列本身在 event-spool.test.ts 驗證）。
const spoolMock = vi.hoisted(() => {
  const enqueue = vi.fn((_queue: string, _row: Record<string, unknown>) => true)
  return {
    enqueueSpooledEvent: enqueue,
    // 與 enqueueSpooledEvent 連動：true → "ok"，false → "failed"。
    enqueueSpooledEventWithStatus: vi.fn((queue: string, row: Record<string, unknown>) =>
      enqueue(queue, row) ? "ok" : "failed"
    ),
    newEventIdentity: () => ({ id: crypto.randomUUID(), occurredAt: new Date().toISOString() })
  }
})
// 只替換佇列與 id 產生；移除無法保存字元的處理沿用正式實作。
vi.mock("@/lib/event-spool", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/event-spool")>()),
  ...spoolMock
}))
vi.mock("@/lib/auth", () => ({
  auth: vi.fn(async () => ({
    user: { id: "user-1", email: "ming@school.edu", name: "王小明", role: "student" }
  }))
}))
// requireUser() reads request-scoped headers via next/headers, which only
// exists inside a real Next.js request scope; the route also validates the
// same provenance rules again on the passed Request, so stub the guard to the
// authenticated user and let the rest of api.ts (zod parsing, error helpers)
// run unmocked.
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ origin: "http://localhost:3000" }))
}))
vi.mock("@/lib/connection-access", () => ({
  checkConnectionAccess: vi.fn(async () => ({ allowed: true, reason: null, rule: null })),
  evaluateConnectionAccess: vi.fn(async () => ({ allowed: true, reason: null, rule: null }))
}))
vi.mock("@/lib/request-ip", () => ({
  getClientIpMetadata: vi.fn(() => ({
    ipAddress: null as string | null,
    ipCountry: null as string | null
  }))
}))
vi.mock("@/lib/ipinfo", () => ({
  lookupIpinfo: vi.fn(async () => ({
    ipCountry: null,
    ipCountryName: null,
    ipAsn: null,
    ipAsnName: null
  }))
}))
// 稽核比照實際實作：綁定與稽核共用同一個交易用戶端，交易失敗時整筆綁定回滾。
vi.mock("@/lib/audit", () => ({
  withAuditTransaction: (
    run: (tx: unknown, audit: (input: unknown) => Promise<unknown>) => Promise<unknown>,
    options?: unknown
  ) =>
    prismaMock.$transaction(
      (tx: typeof prismaMock) => run(tx, (input) => tx.auditLog.create({ data: input as never })),
      options
    )
}))

const SESSION_ID = "session-1"
const SESSION_BASE = {
  id: SESSION_ID,
  courseId: "course-1",
  status: "active",
  autoExpireMinutes: null,
  qrCodeValiditySeconds: 15,
  gracePeriodSeconds: 60
}

const STUDENT = {
  id: "student-1",
  studentCode: "A123456",
  name: "王小明",
  googleEmail: "ming@school.edu",
  userId: "user-1"
}

function minutesAgo(minutes: number) {
  return new Date(Date.now() - minutes * 60_000)
}

function makeSession(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    ...SESSION_BASE,
    createdAt: minutesAgo(40),
    officialStartTime: minutesAgo(30),
    course: { id: "course-1", name: "測試課程", lateThresholdMinutes: 20, status: "active" },
    ...overrides
  }
}

function makeRequest(token: string, sessionId = SESSION_ID) {
  return new Request("http://localhost:3000/api/attendance", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "http://localhost:3000",
      "sec-fetch-site": "same-origin"
    },
    body: JSON.stringify({ token, sessionId })
  })
}

function stubHappyPath(session = makeSession()) {
  prismaMock.attendanceSession.findUnique.mockResolvedValue(session)
  prismaMock.$queryRaw.mockResolvedValue([session])
  prismaMock.student.findFirst.mockResolvedValue(STUDENT)
  prismaMock.courseEnrollment.findUnique.mockResolvedValue({ id: "enroll-1" })
  prismaMock.systemSetting.findUnique.mockResolvedValue(null)
}

// Next.js typed routes widen route handlers to `Response | void`, so awaiting
// POST yields `Response | undefined`. Every case here must return a response,
// so assert at the boundary once instead of narrowing at every call site.
async function callPost(request: Request) {
  const response = await POST(request)
  expect(response).toBeDefined()
  return response as Response
}

beforeEach(() => {
  vi.clearAllMocks()
  // 所有案例共用同一個登入帳號；逐案重置限流計數與錯誤紀錄額度，避免案例互相影響。
  resetRateLimits()
  resetErrorEventThrottle()
  prismaMock.$queryRaw.mockResolvedValue([makeSession()])
  prismaMock.$transaction.mockImplementation(async (fn) =>
    (fn as (tx: typeof prismaMock) => Promise<unknown>)(prismaMock)
  )
})

describe("POST /api/attendance — same-IP limit", () => {
  it("checks capacity after serializing writes for the session and IP", async () => {
    stubHappyPath()
    vi.mocked(getClientIpMetadata).mockReturnValueOnce({ ipAddress: "192.0.2.10", ipCountry: null })
    prismaMock.systemSetting.findUnique.mockResolvedValue({ value: "1" })
    prismaMock.attendanceRecord.findUnique.mockResolvedValue(null)
    prismaMock.attendanceRecord.count.mockResolvedValue(1)

    const response = await callPost(makeRequest(generateToken(SESSION_ID)))

    expect(response.status).toBe(429)
    expect((await response.json()).code).toBe("IP_SHARE_LIMIT_EXCEEDED")
    // $queryRaw 呼叫順序：課程鎖、advisory 鎖、場次鎖、選課鎖（第六輪
    // E Low-2：選課重查改以 FOR SHARE 鎖選課列，排在場次鎖之後、IP 計數之前）。
    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(4)
    const [advisoryLock, ...parameters] = prismaMock.$queryRaw.mock.calls[1]
    const [sessionLock] = prismaMock.$queryRaw.mock.calls[2]
    const [enrollmentLock] = prismaMock.$queryRaw.mock.calls[3]
    expect(String(advisoryLock)).toContain("pg_advisory_xact_lock")
    expect(String(sessionLock)).toContain("FOR SHARE")
    expect(String(enrollmentLock)).toContain("course_enrollments")
    expect(String(enrollmentLock)).toContain("FOR SHARE")
    expect(parameters).toEqual([SESSION_ID, "192.0.2.10"])
    expect(prismaMock.$queryRaw.mock.invocationCallOrder[2]).toBeLessThan(
      prismaMock.attendanceRecord.count.mock.invocationCallOrder[0]
    )
    expect(prismaMock.$queryRaw.mock.invocationCallOrder[3]).toBeLessThan(
      prismaMock.attendanceRecord.count.mock.invocationCallOrder[0]
    )
    expect(prismaMock.attendanceRecord.create).not.toHaveBeenCalled()
  })
})

describe("POST /api/attendance — session and QR deadlines", () => {
  it("does not write attendance if the session expires before it can be locked", async () => {
    stubHappyPath()
    prismaMock.attendanceRecord.findUnique.mockResolvedValue(null)
    prismaMock.$queryRaw
      .mockResolvedValueOnce([{ status: "active" }])
      .mockResolvedValueOnce([{ status: "expired" }])

    const response = await callPost(makeRequest(generateToken(SESSION_ID)))

    expect(response.status).toBe(403)
    expect((await response.json()).code).toBe("SESSION_CLOSED")
    expect(prismaMock.attendanceRecord.create).not.toHaveBeenCalled()
  })

  it.each([
    {
      label: "session deadline",
      autoExpireMinutes: 1,
      tokenAgeMs: 0,
      code: "SESSION_CLOSED",
      status: 403
    },
    {
      label: "QR grace period",
      autoExpireMinutes: null,
      tokenAgeMs: 74_000,
      code: "TOKEN_INVALID",
      status: 400
    }
  ])(
    "rejects a request that crosses the $label before taking the session lock",
    async (scenario) => {
      const startTime = Date.now()
      vi.useFakeTimers({ toFake: ["Date"] })
      vi.setSystemTime(startTime)
      try {
        const session = makeSession({
          createdAt: new Date(startTime - 59_000),
          autoExpireMinutes: scenario.autoExpireMinutes
        })
        stubHappyPath(session)
        prismaMock.attendanceRecord.findUnique.mockResolvedValue(null)
        prismaMock.$queryRaw
          .mockResolvedValueOnce([{ status: "active" }])
          .mockImplementationOnce(async () => {
            vi.setSystemTime(startTime + 2_000)
            return [session]
          })

        const response = await callPost(
          makeRequest(generateToken(SESSION_ID, startTime - scenario.tokenAgeMs))
        )

        expect(response.status).toBe(scenario.status)
        expect((await response.json()).code).toBe(scenario.code)
        expect(prismaMock.attendanceRecord.create).not.toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    }
  )
})

describe("POST /api/attendance — late judgment baseline (F-1 / FR-015)", () => {
  it("marks on_time when the admin opened the session early and the student checks in before officialStart + threshold", async () => {
    const session = makeSession({
      createdAt: minutesAgo(40),
      officialStartTime: minutesAgo(5),
      course: { id: "course-1", name: "測試課程", lateThresholdMinutes: 10, status: "active" }
    })
    stubHappyPath(session)
    prismaMock.attendanceRecord.findUnique.mockResolvedValue(null)
    prismaMock.attendanceRecord.create.mockResolvedValue({
      id: "rec-1",
      sessionId: SESSION_ID,
      studentId: STUDENT.id,
      status: "on_time",
      attendedAt: new Date()
    })

    // The buggy createdAt baseline (40 min ago + 10) would judge late; the
    // correct officialStartTime baseline (5 min ago + 10) judges on_time.
    const response = await callPost(makeRequest(generateToken(SESSION_ID)))

    expect(response.status).toBe(200)
    expect(prismaMock.attendanceRecord.create).toHaveBeenCalledTimes(1)
    expect(prismaMock.attendanceRecord.create.mock.calls[0][0].data.status).toBe("on_time")
  })

  it("marks late when the check-in exceeds officialStartTime + threshold even though the session opened late", async () => {
    // Opened only 10 min ago (buggy createdAt baseline would say on_time),
    // official start 35 min ago, threshold 20 → late.
    const session = makeSession({
      createdAt: minutesAgo(10),
      officialStartTime: minutesAgo(35)
    })
    stubHappyPath(session)
    prismaMock.attendanceRecord.findUnique.mockResolvedValue(null)
    prismaMock.attendanceRecord.create.mockResolvedValue({
      id: "rec-1",
      sessionId: SESSION_ID,
      studentId: STUDENT.id,
      status: "late",
      attendedAt: new Date()
    })

    const response = await callPost(makeRequest(generateToken(SESSION_ID)))

    expect(response.status).toBe(200)
    expect(prismaMock.attendanceRecord.create.mock.calls[0][0].data.status).toBe("late")
  })
})

describe("POST /api/attendance — duplicate semantics (FR-013)", () => {
  it("answers an already-recorded check-in with the duplicate wording instead of an error", async () => {
    stubHappyPath()
    prismaMock.attendanceRecord.findUnique.mockResolvedValue({
      id: "rec-1",
      sessionId: SESSION_ID,
      studentId: STUDENT.id,
      status: "on_time",
      attendedAt: minutesAgo(5)
    })

    const response = await callPost(makeRequest(generateToken(SESSION_ID)))

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.message).toBe("已完成點名")
    expect(body.duplicate).toBe(true)
    expect(prismaMock.attendanceRecord.create).not.toHaveBeenCalled()
  })

  it("converts a concurrent P2002 unique-constraint hit into the duplicate wording instead of a 500 (F-3)", async () => {
    stubHappyPath()
    // First findUnique (pre-check) sees nothing; the create races into the DB
    // unique constraint; the catch path re-reads the winning record.
    prismaMock.attendanceRecord.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({
      id: "rec-winner",
      sessionId: SESSION_ID,
      studentId: STUDENT.id,
      status: "on_time",
      attendedAt: new Date(),
      session: { course: { name: "測試課程" } }
    })
    prismaMock.attendanceRecord.create.mockRejectedValue(
      Object.assign(new Error("Unique constraint failed"), { code: "P2002" })
    )

    const response = await callPost(makeRequest(generateToken(SESSION_ID)))

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.message).toBe("已完成點名")
    expect(body.duplicate).toBe(true)
  })

  it("hides attendedAt for a leave record that kept an earlier check-in time (pre-check path)", async () => {
    stubHappyPath()
    prismaMock.attendanceRecord.findUnique.mockResolvedValue({
      id: "rec-1",
      sessionId: SESSION_ID,
      studentId: STUDENT.id,
      status: "leave",
      // 請假核准不再清除簽到時間（保留稽核痕跡），因此回應必須依 status 收斂顯示。
      attendedAt: minutesAgo(5)
    })

    const response = await callPost(makeRequest(generateToken(SESSION_ID)))

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.status).toBe("leave")
    expect(body.attendedAt).toBeNull()
  })

  it("hides attendedAt for a leave record returned by the P2002 fallback", async () => {
    stubHappyPath()
    prismaMock.attendanceRecord.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({
      id: "rec-winner",
      sessionId: SESSION_ID,
      studentId: STUDENT.id,
      status: "leave",
      attendedAt: minutesAgo(5),
      session: { course: { name: "測試課程" } }
    })
    prismaMock.attendanceRecord.create.mockRejectedValue(
      Object.assign(new Error("Unique constraint failed"), { code: "P2002" })
    )

    const response = await callPost(makeRequest(generateToken(SESSION_ID)))

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.duplicate).toBe(true)
    expect(body.attendedAt).toBeNull()
  })

  it("still returns attendedAt for a checked-in duplicate", async () => {
    stubHappyPath()
    prismaMock.attendanceRecord.findUnique.mockResolvedValue({
      id: "rec-1",
      sessionId: SESSION_ID,
      studentId: STUDENT.id,
      status: "late",
      attendedAt: minutesAgo(5)
    })

    const response = await callPost(makeRequest(generateToken(SESSION_ID)))

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.attendedAt).toEqual(expect.any(String))
  })
})

describe("POST /api/attendance — rejection paths", () => {
  it("rejects a tampered token", async () => {
    stubHappyPath()
    // Flip one character inside the payload (base64url decoders silently drop
    // invalid trailing characters, so appending would decode to the same bytes).
    const token = generateToken(SESSION_ID)
    const tampered = `${token.slice(0, 20)}${token[20] === "A" ? "B" : "A"}${token.slice(21)}`
    const response = await callPost(makeRequest(tampered))

    expect(response.status).toBe(400)
    const body = await response.json()
    // 訊息需以學生可執行的措辭呈現（重新掃描），而非揭露 Token 技術細節。
    expect(body.error).toContain("重新掃描")
    // 學生畫面與管理後台「錯誤紀錄」頁面需靠穩定代碼溝通，而非逐字比對中文訊息。
    expect(body.code).toBe("TOKEN_INVALID")
  })

  it("rejects a valid token bound to a different session", async () => {
    stubHappyPath()
    const response = await callPost(makeRequest(generateToken("other-session")))

    expect(response.status).toBe(400)
  })

  it("rejects check-ins when the session is no longer active", async () => {
    stubHappyPath(makeSession({ status: "closed" }))
    const response = await callPost(makeRequest(generateToken(SESSION_ID)))

    expect(response.status).toBe(403)
    const body = await response.json()
    expect(body.error).toContain("Session 已關閉")
    expect(body.code).toBe("SESSION_CLOSED")
    // 每個錯誤回應都應同步記錄一筆 ErrorEvent，供管理後台「錯誤紀錄」頁面查詢。
    expect(prismaMock.errorEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          code: "SESSION_CLOSED",
          httpStatus: 403,
          sessionId: SESSION_ID
        })
      })
    )
  })

  it("rejects check-ins for an archived course even if a legacy session is still active", async () => {
    const session = makeSession()
    stubHappyPath(makeSession({ course: { ...session.course, status: "archived" } }))
    prismaMock.attendanceRecord.findUnique.mockResolvedValue(null)
    prismaMock.attendanceRecord.create.mockResolvedValue({
      sessionId: SESSION_ID,
      studentId: STUDENT.id,
      status: "late",
      attendedAt: new Date()
    })

    const response = await callPost(makeRequest(generateToken(SESSION_ID)))

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: "SESSION_CLOSED" })
    expect(prismaMock.attendanceRecord.create).not.toHaveBeenCalled()
  })

  it("does not bind a student or write attendance when the course is archived before the write", async () => {
    stubHappyPath()
    prismaMock.student.findFirst.mockResolvedValue({ ...STUDENT, userId: null })
    prismaMock.student.updateMany.mockResolvedValue({ count: 1 })
    prismaMock.attendanceRecord.findUnique.mockResolvedValue(null)
    prismaMock.attendanceRecord.create.mockResolvedValue({
      sessionId: SESSION_ID,
      studentId: STUDENT.id,
      status: "late",
      attendedAt: new Date()
    })
    prismaMock.$queryRaw.mockResolvedValue([{ status: "archived" }])

    const response = await callPost(makeRequest(generateToken(SESSION_ID)))

    expect(response.status).toBe(403)
    expect(prismaMock.student.updateMany).not.toHaveBeenCalled()
    expect(prismaMock.attendanceRecord.create).not.toHaveBeenCalled()
  })

  it("rejects a student not enrolled in the course", async () => {
    stubHappyPath()
    prismaMock.attendanceRecord.findUnique.mockResolvedValue(null)
    prismaMock.courseEnrollment.findUnique.mockResolvedValue(null)

    const response = await callPost(makeRequest(generateToken(SESSION_ID)))

    expect(response.status).toBe(404)
    const body = await response.json()
    expect(body.error).toBe("學生未選修此課程")
    expect(body.code).toBe("NOT_ENROLLED")
  })

  it("never leaks the internal connection-access reason (env var names, matched rule values) to the student", async () => {
    stubHappyPath()
    // 模擬實際會發生的內部原因：提及環境變數名稱，絕不能原樣回給使用者。
    vi.mocked(evaluateConnectionAccess).mockResolvedValueOnce({
      allowed: false,
      reason:
        "無法識別此連線的來源 IP，無法套用連線來源規則，請檢查 TRUSTED_PROXY_MODE 與反向代理設定",
      rule: null
    })

    const response = await callPost(makeRequest(generateToken(SESSION_ID)))

    expect(response.status).toBe(403)
    const body = await response.json()
    expect(body.code).toBe("CONNECTION_BLOCKED")
    expect(body.error).toBe("此連線來源不允許點名，請聯絡課程管理員")
    expect(body.error).not.toContain("TRUSTED_PROXY_MODE")
    // 真正原因只允許寫進 ErrorEvent 的 context（管理後台限定），不可外流到回應內容。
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
})

describe("POST /api/attendance — 學生帳號綁定與稽核 (student_email_bind)", () => {
  const UNBOUND_STUDENT = {
    ...STUDENT,
    googleEmail: null,
    userId: null
  }

  function stubCheckIn(record: Record<string, unknown> = {}) {
    prismaMock.attendanceRecord.findUnique.mockResolvedValue(null)
    prismaMock.attendanceRecord.create.mockResolvedValue({
      id: "rec-1",
      sessionId: SESSION_ID,
      studentId: STUDENT.id,
      status: "on_time",
      attendedAt: new Date(),
      ...record
    })
  }

  it("binds the student and writes the audit record in the same transaction", async () => {
    stubHappyPath()
    prismaMock.student.findFirst.mockResolvedValue(UNBOUND_STUDENT)
    prismaMock.student.updateMany.mockResolvedValue({ count: 1 })
    stubCheckIn()

    const response = await callPost(makeRequest(generateToken(SESSION_ID)))

    expect(response.status).toBe(200)
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1)
    expect(prismaMock.student.updateMany).toHaveBeenCalledTimes(1)
    expect(prismaMock.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventType: "student_email_bind",
        actorEmail: "ming@school.edu",
        target: expect.objectContaining({ studentId: STUDENT.id, bindMethod: "email" })
      })
    })
  })

  it("does not bind or audit when another account already claimed the student", async () => {
    stubHappyPath()
    prismaMock.student.findFirst.mockResolvedValue(UNBOUND_STUDENT)
    // 條件式更新在競態下搶輸時 count 為 0，交易應回滾並回覆 409。
    prismaMock.student.updateMany.mockResolvedValue({ count: 0 })

    const response = await callPost(makeRequest(generateToken(SESSION_ID)))

    expect(response.status).toBe(409)
    const body = await response.json()
    expect(body.code).toBe("STUDENT_ALREADY_BOUND")
    expect(prismaMock.auditLog.create).not.toHaveBeenCalled()
    expect(prismaMock.attendanceRecord.create).not.toHaveBeenCalled()
  })

  it("fails the check-in instead of keeping an unauthorized bind when the audit cannot be written", async () => {
    stubHappyPath()
    prismaMock.student.findFirst.mockResolvedValue(UNBOUND_STUDENT)
    prismaMock.student.updateMany.mockResolvedValue({ count: 1 })
    prismaMock.auditLog.create.mockRejectedValue(
      Object.assign(new Error("permission denied for table audit_logs"), { code: "42501" })
    )
    stubCheckIn()

    const response = await callPost(makeRequest(generateToken(SESSION_ID)))

    expect(response.status).toBe(500)
    expect(prismaMock.auditLog.create).toHaveBeenCalledTimes(1)
    // 交易失敗後不再繼續點名，資料庫端的實際回滾由真實 PostgreSQL 測試驗證。
    expect(prismaMock.attendanceRecord.create).not.toHaveBeenCalled()
  })
})

describe("POST /api/attendance — rate limit", () => {
  it("counts per signed-in account even when every request claims a different source IP", async () => {
    // 來源 IP 取自轉發標頭，origin 可被直連時能由用戶端任意指定；限流不可因此被繞過。
    prismaMock.attendanceSession.findUnique.mockResolvedValue(null)
    const statuses: number[] = []
    for (let i = 0; i < 61; i++) {
      vi.mocked(getClientIpMetadata).mockReturnValueOnce({
        ipAddress: `198.51.100.${i}`,
        ipCountry: null
      })
      statuses.push((await callPost(makeRequest(generateToken(SESSION_ID)))).status)
    }

    expect(statuses.slice(0, 60).every((status) => status === 404)).toBe(true)
    expect(statuses[60]).toBe(429)
  })

  it("counts requests with a malformed body toward the limit", async () => {
    // 限流排在解析請求內容之前：格式錯誤的請求不能拿來無限重送。
    const malformed = () =>
      new Request("http://localhost:3000/api/attendance", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:3000",
          "sec-fetch-site": "same-origin"
        },
        body: JSON.stringify({ token: 1 })
      })
    const statuses: number[] = []
    for (let i = 0; i < 61; i++) statuses.push((await callPost(malformed())).status)

    expect(statuses.slice(0, 60).every((status) => status === 400)).toBe(true)
    expect(statuses[60]).toBe(429)
    expect(prismaMock.attendanceSession.findUnique).not.toHaveBeenCalled()

    // 格式錯誤的請求歸屬到登入帳號，因此受該帳號自己的即時寫入額度（每分鐘 30 筆）
    // 約束，不會佔用所有流程共用的額度；超出的 30 筆改走分批寫入，一筆都不會少。
    const validationEvents = prismaMock.errorEvent.create.mock.calls
      .map((call) => (call as unknown as [{ data: Record<string, unknown> }])[0].data)
      .filter((data) => data.code === "VALIDATION_ERROR")
    expect(validationEvents).toHaveLength(30)
    expect(validationEvents[0]).toMatchObject({
      userId: "user-1",
      userEmail: "ming@school.edu",
      path: "/api/attendance",
      method: "POST"
    })
    const queuedEvents = spoolMock.enqueueSpooledEvent.mock.calls
      .map((call) => call[1])
      .filter((row) => row.code === "VALIDATION_ERROR")
    expect(queuedEvents).toHaveLength(30)
    expect(queuedEvents[0]).toMatchObject({ userId: "user-1", path: "/api/attendance" })
  })
})

describe("POST /api/attendance — v0.14.0 安全修復 (H1/H2)", () => {
  it("rejects a name-only match: no email/userId binding means STUDENT_NOT_LINKED", async () => {
    stubHappyPath()
    // Email 與 userId 都查不到：過去會以 Google 顯示名稱比對唯一候選人自動綁定。
    prismaMock.student.findFirst.mockResolvedValue(null)
    prismaMock.student.findMany.mockResolvedValue([
      { id: "student-9", studentCode: "A999", name: "王小明", googleEmail: null, userId: null }
    ])

    const response = await callPost(makeRequest(generateToken(SESSION_ID)))

    expect(response.status).toBe(404)
    expect((await response.json()).code).toBe("STUDENT_NOT_LINKED")
    expect(prismaMock.student.findMany).not.toHaveBeenCalled()
    expect(prismaMock.attendanceRecord.create).not.toHaveBeenCalled()
  })

  it("allows a different account to use the same token (per-user claim, v0.14.1)", async () => {
    stubHappyPath()
    prismaMock.attendanceRecord.findUnique.mockResolvedValue(null)
    prismaMock.attendanceRecord.create.mockResolvedValue({
      id: "rec-1",
      sessionId: SESSION_ID,
      studentId: STUDENT.id,
      status: "on_time",
      attendedAt: new Date()
    })
    // P2002 在複合主鍵 (tokenHash, userId) 下只可能是同一帳號的重送；
    // 不同帳號是不同主鍵，不會衝突——此案模擬本帳號已認領過，重送仍放行。
    prismaMock.qrTokenUse.create.mockRejectedValueOnce(
      Object.assign(new Error("Unique constraint failed"), { code: "P2002" })
    )

    const response = await callPost(makeRequest(generateToken(SESSION_ID)))

    expect(response.status).toBe(200)
    expect(prismaMock.attendanceRecord.create).toHaveBeenCalledTimes(1)
  })

  it("allows the same account to resubmit the same token (network retry)", async () => {
    stubHappyPath()
    prismaMock.attendanceRecord.findUnique.mockResolvedValue(null)
    prismaMock.attendanceRecord.create.mockResolvedValue({
      id: "rec-1",
      sessionId: SESSION_ID,
      studentId: STUDENT.id,
      status: "on_time",
      attendedAt: new Date()
    })
    prismaMock.qrTokenUse.create.mockRejectedValueOnce(
      Object.assign(new Error("Unique constraint failed"), { code: "P2002" })
    )

    const response = await callPost(makeRequest(generateToken(SESSION_ID)))

    expect(response.status).toBe(200)
    expect(prismaMock.attendanceRecord.create).toHaveBeenCalledTimes(1)
  })

  it("does not claim the token when the student is not enrolled (A-3)", async () => {
    stubHappyPath()
    prismaMock.attendanceRecord.findUnique.mockResolvedValue(null)
    prismaMock.courseEnrollment.findUnique.mockResolvedValue(null)

    const response = await callPost(makeRequest(generateToken(SESSION_ID)))

    expect(response.status).toBe(404)
    expect((await response.json()).code).toBe("NOT_ENROLLED")
    // 認領已移到選課檢查與交易之後：未選課的失敗嘗試不得燒掉合法學生的 token。
    expect(prismaMock.qrTokenUse.create).not.toHaveBeenCalled()
    expect(prismaMock.attendanceRecord.create).not.toHaveBeenCalled()
  })

  it("rejects check-in when enrollment is removed inside the transaction (E L2)", async () => {
    stubHappyPath()
    prismaMock.attendanceRecord.findUnique.mockResolvedValue(null)
    // 交易外檢查時仍在選課；交易內以 FOR SHARE 重查時已被退選（空陣列），
    // 點名必須被擋下且不得認領 token。$queryRaw 呼叫順序：課程鎖、場次鎖、
    // 選課鎖（第六輪 E Low-2：重查改以 FOR SHARE 鎖選課列）。
    const sessionRow = [makeSession()]
    prismaMock.$queryRaw
      .mockResolvedValueOnce(sessionRow)
      .mockResolvedValueOnce(sessionRow)
      .mockResolvedValueOnce([])

    const response = await callPost(makeRequest(generateToken(SESSION_ID)))

    expect(response.status).toBe(404)
    expect((await response.json()).code).toBe("NOT_ENROLLED")
    expect(prismaMock.qrTokenUse.create).not.toHaveBeenCalled()
    expect(prismaMock.attendanceRecord.create).not.toHaveBeenCalled()
  })

  it("does not claim the token when the IP share limit is exceeded (A-3)", async () => {
    stubHappyPath()
    vi.mocked(getClientIpMetadata).mockReturnValueOnce({ ipAddress: "192.0.2.10", ipCountry: null })
    prismaMock.systemSetting.findUnique.mockResolvedValue({ value: "1" })
    prismaMock.attendanceRecord.findUnique.mockResolvedValue(null)
    prismaMock.attendanceRecord.count.mockResolvedValue(1)

    const response = await callPost(makeRequest(generateToken(SESSION_ID)))

    expect(response.status).toBe(429)
    expect((await response.json()).code).toBe("IP_SHARE_LIMIT_EXCEEDED")
    // IP 超限在交易內拋錯、認領在 IP 檢查之後：token 不會被這次失敗燒掉。
    expect(prismaMock.qrTokenUse.create).not.toHaveBeenCalled()
    expect(prismaMock.attendanceRecord.create).not.toHaveBeenCalled()
  })
})
