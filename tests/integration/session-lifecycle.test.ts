import { beforeEach, describe, expect, it, vi } from "vitest"

// Route-level integration tests for the AttendanceSession state machine.
// Guards (requireAdmin), Prisma and audit logging are mocked at the module
// boundary; each handler's status checks and transitions run for real.
// Covered transitions (FR-007/007a/007c, reopen as an admin recovery path):
//   open        : course archived → 404; existing active → 409
//   close       : any status → closed, except voided → 400
//   reopen      : closed/expired → active; active → 409; voided → 400;
//                 archived course → 400; clears a stale autoExpireMinutes
//   void        : non-active → voided + reason; active → 400
//   PATCH settings: only while active

const prismaMock = vi.hoisted(() => ({
  attendanceSession: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateManyAndReturn: vi.fn(),
    deleteMany: vi.fn()
  },
  rollCallHandoff: { deleteMany: vi.fn() },
  attendanceRecord: {
    groupBy: vi.fn(),
    findFirst: vi.fn(),
    deleteMany: vi.fn()
  },
  leaveRecord: {
    deleteMany: vi.fn()
  },
  courseEnrollment: {
    deleteMany: vi.fn()
  },
  course: {
    update: vi.fn(),
    delete: vi.fn()
  },
  session: {
    findUnique: vi.fn()
  },
  // 交易內會重新讀取操作者目前的角色與課程存取範圍。
  user: {
    findUnique: vi.fn()
  },
  auditLog: {
    create: vi.fn(async (_args: unknown) => ({}))
  },
  errorEvent: {
    create: vi.fn(async () => ({}))
  },
  $queryRaw: vi.fn(),
  $transaction: vi.fn((...args: unknown[]): Promise<unknown> => Promise.resolve(args))
}))

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))
vi.mock("@/lib/auth", () => ({
  auth: vi.fn(async () => ({
    user: { id: "admin-1", email: "teacher@school.edu", name: "教師", role: "admin" }
  }))
}))
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ origin: "http://localhost:3000" }))
}))
vi.mock("@/lib/connection-access", () => ({
  checkConnectionAccess: vi.fn(async () => ({ allowed: true, reason: null, rule: null })),
  evaluateConnectionAccess: vi.fn(async () => ({ allowed: true, reason: null, rule: null }))
}))
// 稽核比照實際實作：經過同一個交易用戶端寫入，讓測試能驗證異動與稽核一起提交。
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
vi.mock("@/lib/qrcode", () => ({
  generateQRCodeDataURL: vi.fn(async () => "data:image/png;base64,x"),
  buildCheckinUrl: vi.fn(() => "http://localhost:3000/checkin")
}))

import { DELETE as archiveCourse } from "@/app/api/courses/[id]/route"
import { POST as createSession } from "@/app/api/courses/[id]/sessions/route"
import { POST as closeSession } from "@/app/api/sessions/[id]/close/route"
import { POST as reopenSession } from "@/app/api/sessions/[id]/reopen/route"
import { PATCH as changeSessionSettings } from "@/app/api/sessions/[id]/route"
import { GET as sessionStream } from "@/app/api/sessions/[id]/stream/route"
import { POST as voidSession } from "@/app/api/sessions/[id]/void/route"
import { hashSessionToken } from "@/lib/auth-session"

const COURSE_ID = "course-1"
const SESSION_ID = "session-1"

function minutesAgo(minutes: number) {
  return new Date(Date.now() - minutes * 60_000)
}

function makeSession(overrides: Record<string, unknown> = {}) {
  return {
    id: SESSION_ID,
    courseId: COURSE_ID,
    status: "active",
    autoExpireMinutes: null,
    qrCodeValiditySeconds: 15,
    gracePeriodSeconds: 60,
    officialStartTime: minutesAgo(30),
    createdAt: minutesAgo(30),
    voidReason: null,
    course: { status: "active" },
    ...overrides
  }
}

function adminRequest(body?: unknown) {
  return new Request("http://localhost:3000/api/x", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "http://localhost:3000",
      "sec-fetch-site": "same-origin"
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
}

const routeParams = (id = SESSION_ID) => ({ params: Promise.resolve({ id }) })
const courseRouteParams = (id = COURSE_ID) => ({ params: Promise.resolve({ id }) })

function courseDeletionRequest(permanent = false) {
  const url = new URL(`/api/courses/${COURSE_ID}`, "http://localhost:3000")
  if (permanent) url.searchParams.set("permanent", "true")
  return new Request(url, { method: "DELETE" })
}

// Route handlers accept (Request, { params }) and resolve to Response | void
// under Next.js typed routes; assert a response came back and narrow once here.
type SessionRouteHandler = (
  request: Request,
  props: { params: Promise<Record<string, string>> }
) => Promise<Response | undefined> | Response | undefined

async function callPost(handler: SessionRouteHandler, request: Request, props: unknown) {
  const response = await handler(request, props as { params: Promise<Record<string, string>> })
  expect(response).toBeDefined()
  return response as Response
}

beforeEach(() => {
  vi.clearAllMocks()
  lockedSessionStatus = "active"
  prismaMock.attendanceSession.findMany.mockResolvedValue([])
  // $queryRaw 同時服務 lockCourse（courses 表）與 lockAttendanceSession
  //（attendance_sessions 表，E-B1）：按 SQL 區分回傳，場次鎖的狀態由
  // setLockedSessionStatus 控制，預設 active。
  prismaMock.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
    const sql = strings.join("")
    if (sql.includes("attendance_sessions")) return [{ status: lockedSessionStatus }]
    return [
      {
        id: COURSE_ID,
        name: "課程",
        dayOfWeek: 1,
        startTime: "09:00",
        endTime: "10:00",
        lateThresholdMinutes: 10,
        status: "active"
      }
    ]
  })
  prismaMock.user.findUnique.mockResolvedValue({
    role: "admin",
    courseAccessRestricted: false,
    permissionOverrides: [],
    courseAccess: []
  })
  prismaMock.$transaction.mockImplementation(async (fn) =>
    (fn as (tx: typeof prismaMock) => Promise<unknown>)(prismaMock)
  )
})

// 場次鎖（FOR UPDATE）讀到的狀態：模擬「取鎖當下已提交」的最新狀態。
// 並行作廢先提交時，重開交易取鎖後讀到的是 voided，不是重查快照的 closed。
let lockedSessionStatus = "active"
function setLockedSessionStatus(status: string) {
  lockedSessionStatus = status
}

describe("DELETE /api/courses/[id] — archive", () => {
  it("closes active sessions when archiving and preserves historical records", async () => {
    prismaMock.attendanceSession.updateManyAndReturn.mockResolvedValue([{ id: SESSION_ID }])

    const response = await callPost(archiveCourse, courseDeletionRequest(), courseRouteParams())

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ message: "課程已封存" })
    expect(prismaMock.attendanceSession.updateManyAndReturn).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { courseId: COURSE_ID, status: "active" },
        data: { status: "closed" }
      })
    )
  })

  it("leaves history in place when an archive request is repeated", async () => {
    prismaMock.$queryRaw.mockResolvedValue([{ status: "archived" }])

    const response = await callPost(archiveCourse, courseDeletionRequest(), courseRouteParams())

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ message: "課程已封存" })
    expect(prismaMock.attendanceRecord.deleteMany).not.toHaveBeenCalled()
    expect(prismaMock.course.delete).not.toHaveBeenCalled()
  })

  it("rejects explicit permanent deletion of an active course", async () => {
    const response = await callPost(archiveCourse, courseDeletionRequest(true), courseRouteParams())

    expect(response.status).toBe(409)
    expect(prismaMock.course.update).not.toHaveBeenCalled()
    expect(prismaMock.course.delete).not.toHaveBeenCalled()
  })

  it("still accepts explicitly requested permanent deletion of an archived course", async () => {
    prismaMock.$queryRaw.mockResolvedValue([{ status: "archived" }])
    prismaMock.attendanceSession.findMany.mockResolvedValue([{ id: SESSION_ID }])

    const response = await callPost(archiveCourse, courseDeletionRequest(true), courseRouteParams())

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ message: "課程已刪除" })
    expect(prismaMock.attendanceRecord.deleteMany).toHaveBeenCalledWith({
      where: { sessionId: { in: [SESSION_ID] } }
    })
    expect(prismaMock.course.delete).toHaveBeenCalledWith({ where: { id: COURSE_ID } })
  })
})

describe("GET /api/sessions/[id]/stream — administrator session lifetime", () => {
  it("ends the stream before the next QR update after the login session expires", async () => {
    vi.useFakeTimers()
    const abort = new AbortController()
    try {
      prismaMock.session.findUnique.mockResolvedValue({
        expires: new Date(Date.now() + 1000),
        user: { role: "admin", courseAccess: [] }
      })
      prismaMock.attendanceSession.findUnique.mockResolvedValue(
        makeSession({ course: { enrollments: [{ studentId: "enrolled" }] }, records: [] })
      )
      prismaMock.attendanceRecord.groupBy.mockResolvedValue([
        { status: "late", _count: { _all: 1 } }
      ])
      prismaMock.attendanceRecord.findFirst.mockResolvedValue(null)
      const response = await callPost(
        sessionStream,
        new Request("http://localhost:3000/api/sessions/session-1/stream", {
          headers: { cookie: "authjs.session-token=test-admin-session" },
          signal: abort.signal
        }),
        routeParams()
      )
      if (!response.body) throw new Error("Expected a stream response body")
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      expect(decoder.decode((await reader.read()).value)).toContain("event: qrcode_update")
      // 資料庫只存雜湊：查詢條件不可是 cookie 原文。
      expect(prismaMock.session.findUnique.mock.calls[0][0].where.sessionToken).toBe(
        hashSessionToken("test-admin-session")
      )
      const stats = decoder.decode((await reader.read()).value)
      expect(stats).toContain("event: attendance_count")
      expect(stats).toContain('"lateCount":1')
      // 即使最新一筆簽到已退選，也只能取現有名冊中的紀錄。
      for (const query of [
        prismaMock.attendanceRecord.groupBy,
        prismaMock.attendanceRecord.findFirst
      ]) {
        expect(query.mock.calls[0]?.[0].where).toMatchObject({
          sessionId: SESSION_ID,
          studentId: { in: ["enrolled"] }
        })
      }

      await vi.advanceTimersByTimeAsync(15_000)
      expect(await reader.read()).toMatchObject({ done: true })
    } finally {
      abort.abort()
      vi.useRealTimers()
    }
  })
})

describe("POST /api/courses/[id]/sessions — opening rules (FR-007c)", () => {
  it("creates an active session when the course is active and no session is open", async () => {
    prismaMock.attendanceSession.findFirst.mockResolvedValue(null)
    prismaMock.attendanceSession.create.mockResolvedValue(makeSession({ status: "active" }))

    const response = await callPost(
      createSession,
      adminRequest({
        officialStartTime: minutesAgo(1).toISOString(),
        autoExpireMinutes: null,
        qrCodeValiditySeconds: 15,
        gracePeriodSeconds: 60
      }),
      courseRouteParams()
    )

    expect(response.status).toBe(201)
    expect(prismaMock.attendanceSession.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ courseId: COURSE_ID })
      })
    )
  })

  it("refuses to open a second session while one is already active (FR-007c)", async () => {
    prismaMock.attendanceSession.findFirst.mockResolvedValue(makeSession())

    const response = await callPost(
      createSession,
      adminRequest({
        officialStartTime: minutesAgo(1).toISOString(),
        qrCodeValiditySeconds: 15,
        gracePeriodSeconds: 60
      }),
      courseRouteParams()
    )

    expect(response.status).toBe(409)
    expect(prismaMock.attendanceSession.create).not.toHaveBeenCalled()
  })

  it("refuses to open a session for an archived course (FR-002)", async () => {
    prismaMock.$queryRaw.mockResolvedValue([{ status: "archived" }])

    const response = await callPost(
      createSession,
      adminRequest({
        officialStartTime: minutesAgo(1).toISOString(),
        qrCodeValiditySeconds: 15,
        gracePeriodSeconds: 60
      }),
      courseRouteParams()
    )

    expect(response.status).toBe(404)
    expect(prismaMock.attendanceSession.create).not.toHaveBeenCalled()
  })
})

describe("POST /api/sessions/[id]/close — close rules (FR-007a)", () => {
  it("closes an active session", async () => {
    prismaMock.attendanceSession.findUnique.mockResolvedValue(makeSession({ status: "active" }))
    prismaMock.attendanceSession.update.mockResolvedValue(makeSession({ status: "closed" }))

    const response = await callPost(closeSession, adminRequest(), routeParams())

    expect(response.status).toBe(200)
    expect(prismaMock.attendanceSession.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "closed" } })
    )
  })

  it("closes an expired session (late-arrivals cleanup)", async () => {
    setLockedSessionStatus("expired")
    prismaMock.attendanceSession.findUnique.mockResolvedValue(makeSession({ status: "expired" }))
    prismaMock.attendanceSession.update.mockResolvedValue(makeSession({ status: "closed" }))

    const response = await callPost(closeSession, adminRequest(), routeParams())

    expect(response.status).toBe(200)
  })

  it("preserves a session voided before it acquires the course lock", async () => {
    setLockedSessionStatus("voided")
    prismaMock.attendanceSession.findUnique
      .mockResolvedValueOnce(makeSession({ status: "closed" }))
      .mockResolvedValueOnce(makeSession({ status: "voided" }))

    const response = await callPost(closeSession, adminRequest(), routeParams())

    expect(response.status).toBe(400)
    expect(prismaMock.attendanceSession.update).not.toHaveBeenCalled()
  })

  it("does not close a session voided by a concurrent transaction (E-B1)", async () => {
    // 並行作廢在關閉交易取鎖前提交：場次鎖讀到 voided，關閉必須拒絕，
    // 即使交易外的預查與交易內的 findUnique 快照仍是 closed。
    setLockedSessionStatus("voided")
    prismaMock.attendanceSession.findUnique.mockResolvedValue(makeSession({ status: "closed" }))

    const response = await callPost(closeSession, adminRequest(), routeParams())

    expect(response.status).toBe(400)
    expect(prismaMock.attendanceSession.update).not.toHaveBeenCalled()
  })
})

describe("POST /api/sessions/[id]/reopen — reopen rules", () => {
  it.each(["closed", "expired"])("reopens a %s session to active", async (fromStatus) => {
    setLockedSessionStatus(fromStatus)
    prismaMock.attendanceSession.findUnique.mockResolvedValue(makeSession({ status: fromStatus }))
    prismaMock.attendanceSession.findFirst.mockResolvedValue(null)
    prismaMock.attendanceSession.update.mockResolvedValue(makeSession({ status: "active" }))

    const response = await callPost(reopenSession, adminRequest(), routeParams())

    expect(response.status).toBe(200)
    expect(prismaMock.attendanceSession.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "active" }) })
    )
  })

  it("does not revive a session voided by a concurrent transaction (E-B1)", async () => {
    // 重開與作廢並行：重開交易先取課程鎖、後取場次鎖；作廢方先提交後，
    // 重開取鎖時讀到 voided，必須拒絕復活。交易外預查與 findUnique
    // 快照仍是 closed，不可作為閘門依據。
    setLockedSessionStatus("voided")
    prismaMock.attendanceSession.findUnique.mockResolvedValue(makeSession({ status: "closed" }))
    prismaMock.attendanceSession.findFirst.mockResolvedValue(null)

    const response = await callPost(reopenSession, adminRequest(), routeParams())

    expect(response.status).toBe(400)
    expect(prismaMock.attendanceSession.update).not.toHaveBeenCalled()
  })

  it("refuses to reopen while the session is already active", async () => {
    prismaMock.attendanceSession.findUnique.mockResolvedValue(makeSession({ status: "active" }))

    const response = await callPost(reopenSession, adminRequest(), routeParams())

    expect(response.status).toBe(409)
    expect(prismaMock.attendanceSession.update).not.toHaveBeenCalled()
  })

  it("refuses to reopen a voided session (voided is terminal)", async () => {
    setLockedSessionStatus("voided")
    prismaMock.attendanceSession.findUnique.mockResolvedValue(makeSession({ status: "voided" }))

    const response = await callPost(reopenSession, adminRequest(), routeParams())

    expect(response.status).toBe(400)
    expect(prismaMock.attendanceSession.update).not.toHaveBeenCalled()
  })

  it("refuses to reopen a session of an archived course", async () => {
    prismaMock.attendanceSession.findUnique.mockResolvedValue(makeSession({ status: "closed" }))
    prismaMock.$queryRaw.mockResolvedValue([{ status: "archived" }])

    const response = await callPost(reopenSession, adminRequest(), routeParams())

    expect(response.status).toBe(400)
    expect(prismaMock.attendanceSession.update).not.toHaveBeenCalled()
  })

  it("refuses to reopen when another session of the same course is active (FR-007c)", async () => {
    setLockedSessionStatus("closed")
    prismaMock.attendanceSession.findUnique.mockResolvedValue(makeSession({ status: "closed" }))
    prismaMock.attendanceSession.findFirst.mockResolvedValue(makeSession({ id: "other-1" }))

    const response = await callPost(reopenSession, adminRequest(), routeParams())

    expect(response.status).toBe(409)
    expect(prismaMock.attendanceSession.update).not.toHaveBeenCalled()
  })

  it("clears a stale autoExpireMinutes so the reopened session does not immediately expire again", async () => {
    setLockedSessionStatus("closed")
    // autoExpireMinutes=30, created 40 min ago → the old deadline is in the past.
    prismaMock.attendanceSession.findUnique.mockResolvedValue(
      makeSession({ status: "closed", autoExpireMinutes: 30, createdAt: minutesAgo(40) })
    )
    prismaMock.attendanceSession.findFirst.mockResolvedValue(null)
    prismaMock.attendanceSession.update.mockResolvedValue(
      makeSession({ status: "active", autoExpireMinutes: null })
    )

    const response = await callPost(reopenSession, adminRequest(), routeParams())

    expect(response.status).toBe(200)
    expect(prismaMock.attendanceSession.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "active", autoExpireMinutes: null })
      })
    )
  })

  it("keeps a still-future autoExpireMinutes when reopening", async () => {
    setLockedSessionStatus("closed")
    prismaMock.attendanceSession.findUnique.mockResolvedValue(
      makeSession({ status: "closed", autoExpireMinutes: 30, createdAt: minutesAgo(5) })
    )
    prismaMock.attendanceSession.findFirst.mockResolvedValue(null)
    prismaMock.attendanceSession.update.mockResolvedValue(
      makeSession({ status: "active", autoExpireMinutes: 30 })
    )

    const response = await callPost(reopenSession, adminRequest(), routeParams())

    expect(response.status).toBe(200)
    // The handler omits autoExpireMinutes from the update payload when the old
    // deadline is still in the future, leaving the DB value untouched.
    expect(prismaMock.attendanceSession.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: "active" }
      })
    )
  })
})

describe("POST /api/sessions/[id]/void — void rules (FR-007)", () => {
  it("voids a closed session with the given reason and writes an audit log", async () => {
    setLockedSessionStatus("closed")
    prismaMock.attendanceSession.findUnique.mockResolvedValue(makeSession({ status: "closed" }))
    prismaMock.attendanceSession.update.mockResolvedValue(
      makeSession({ status: "voided", voidReason: "誤開" })
    )

    const response = await callPost(voidSession, adminRequest({ reason: "誤開" }), routeParams())

    expect(response.status).toBe(200)
    expect(prismaMock.attendanceSession.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "voided", voidReason: "誤開" })
      })
    )
    // 作廢與稽核必須在同一筆交易內完成。
    expect(prismaMock.$transaction).toHaveBeenCalled()
    expect(prismaMock.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventType: "void_session",
        target: expect.objectContaining({ sessionId: SESSION_ID }),
        reason: "誤開"
      })
    })
  })

  it("preserves a session reopened before it acquires the course lock", async () => {
    prismaMock.attendanceSession.findUnique
      .mockResolvedValueOnce(makeSession({ status: "closed" }))
      .mockResolvedValueOnce(makeSession({ status: "active" }))

    const response = await callPost(voidSession, adminRequest({ reason: "誤開" }), routeParams())

    expect(response.status).toBe(400)
    expect(prismaMock.attendanceSession.update).not.toHaveBeenCalled()
  })

  it("rejects an empty reason", async () => {
    const response = await callPost(voidSession, adminRequest({ reason: "  " }), routeParams())

    expect(response.status).toBe(400)
    expect(prismaMock.attendanceSession.findUnique).not.toHaveBeenCalled()
  })
})

describe("PATCH /api/sessions/[id] — settings lifecycle", () => {
  it("does not change or audit settings when the conditional write finds an expired session", async () => {
    prismaMock.attendanceSession.findUnique.mockResolvedValue(makeSession())
    prismaMock.attendanceSession.updateManyAndReturn.mockResolvedValue([])

    const response = await callPost(
      changeSessionSettings,
      adminRequest({ qrCodeValiditySeconds: 30 }),
      routeParams()
    )

    expect(response.status).toBe(403)
    expect(prismaMock.attendanceSession.updateManyAndReturn).toHaveBeenCalledWith({
      where: { id: SESSION_ID, status: "active" },
      data: { qrCodeValiditySeconds: 30 }
    })
    expect(prismaMock.auditLog.create).not.toHaveBeenCalled()
  })
})
