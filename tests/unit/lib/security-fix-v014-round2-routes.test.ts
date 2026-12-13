import { beforeEach, describe, expect, it, vi } from "vitest"

// 第二輪回歸測試：建課 scope（E L-3／L8）與作廢場次交易內重查（E L-2）。
// Prisma 與稽核交易以 mock 隔離，路由、守衛與 zod 驗證走真實實作。

const mocks = vi.hoisted(() => ({
  assertActorScope: vi.fn(),
  requirePermission: vi.fn(),
  courseAccessCreate: vi.fn(async () => ({})),
  courseCreate: vi.fn(async (args: { data: Record<string, unknown> }) => ({
    id: "course-new",
    ...args.data
  })),
  // 按 where.id 區分回傳（E-B1）：session-1 是場次，rec-1 是出席紀錄 ID，
  // 拿紀錄 ID 查場次必須回 null——順序型 mockResolvedValueOnce 會把
  // 錯 ID 的查詢也餵成正確結果，掩蓋此類回歸。
  attendanceSessionFindUnique: vi.fn(async (args: { where: { id: string } }) => {
    if (args?.where?.id === "session-1") return { status: "active", courseId: "course-1" }
    return null
  }),
  attendanceRecordUpdate: vi.fn(async (args: unknown) => args),
  attendanceRecordCreate: vi.fn(async () => ({})),
  attendanceRecordUpsert: vi.fn(async () => ({ id: "rec-1" })),
  leaveRecordCreate: vi.fn(async () => ({ id: "leave-1" })),
  safelyEnqueueRagicSync: vi.fn(async () => undefined),
  recordErrorEvent: vi.fn(async () => undefined)
}))

// 交易內鎖定讀取的回傳狀態：預設 active，作廢案例改為 voided。
// $queryRaw 以模板值帶入 sessionId，按 id 區分：非場次 ID（例如誤傳的
// 紀錄 ID rec-1）回空陣列，路由必須視為場次不存在而 404。
// 選課鎖查詢（course_enrollments）另以 enrollmentRemoved 區分：預設回傳
// 選課列，退選案例回空陣列，路由必須視為未選課而拒絕寫入。
const lockState = vi.hoisted(() => ({ status: "active", enrollmentRemoved: false }))
const txQueryRaw = vi.hoisted(() =>
  vi.fn(async (strings: unknown, ...values: unknown[]) => {
    const sql = Array.isArray(strings) ? strings.join(" ") : String(strings ?? "")
    if (sql.includes("course_enrollments")) {
      return lockState.enrollmentRemoved ? [] : [{ studentId: "student-1" }]
    }
    const id = values.find((value) => typeof value === "string")
    if (id !== "session-1") return []
    return [{ status: lockState.status }]
  })
)

vi.mock("@/lib/actor-scope", () => ({ assertActorScope: mocks.assertActorScope }))
vi.mock("@/lib/auth", () => ({
  auth: vi.fn(async () => null),
  signIn: vi.fn(),
  signOut: vi.fn()
}))
vi.mock("@/lib/error-events", () => ({ recordErrorEvent: mocks.recordErrorEvent }))
vi.mock("@/lib/ragic-sync", () => ({
  safelyEnqueueRagicSync: mocks.safelyEnqueueRagicSync
}))
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ origin: "http://localhost:3000" }))
}))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    course: { create: mocks.courseCreate },
    courseAccess: { create: mocks.courseAccessCreate },
    attendanceSession: { findUnique: mocks.attendanceSessionFindUnique },
    attendanceRecord: {
      findUnique: vi.fn(async () => null),
      update: mocks.attendanceRecordUpdate,
      create: mocks.attendanceRecordCreate,
      upsert: mocks.attendanceRecordUpsert
    },
    leaveRecord: { create: mocks.leaveRecordCreate },
    courseEnrollment: { findUnique: vi.fn(async () => ({ id: "enroll-1" })) }
  }
}))
vi.mock("@/lib/audit", () => ({
  withAuditTransaction: async (run: (tx: unknown, audit: unknown) => Promise<unknown>) =>
    run(
      {
        course: { create: mocks.courseCreate },
        courseAccess: { create: mocks.courseAccessCreate },
        attendanceSession: { findUnique: mocks.attendanceSessionFindUnique },
        attendanceRecord: {
          findUnique: vi.fn(async () => null),
          update: mocks.attendanceRecordUpdate,
          create: mocks.attendanceRecordCreate,
          upsert: mocks.attendanceRecordUpsert
        },
        leaveRecord: { create: mocks.leaveRecordCreate },
        courseEnrollment: { findUnique: vi.fn(async () => ({ id: "enroll-1" })) },
        $queryRaw: txQueryRaw
      },
      async () => ({})
    )
}))
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    requirePermission: mocks.requirePermission,
    requireStaff: async () => mocks.requirePermission(),
    requireUser: async () => mocks.requirePermission()
  }
})

import { PUT as updateAttendance } from "@/app/api/attendance/[id]/route"
import { POST as createCourse } from "@/app/api/courses/route"
import { POST as addLeave } from "@/app/api/leave/route"

const STAFF = {
  id: "staff-1",
  email: "staff@example.test",
  name: "Staff",
  role: "user" as const,
  permissions: { course_create: true, attendance_override: true } as never,
  restrictedCourseIds: null as string[] | null
}

function signInAs(staff: typeof STAFF) {
  mocks.requirePermission.mockResolvedValue({ user: staff })
}

// Next.js typed routes widen handlers to `Response | void`; every case here
// must return a response, so assert at the boundary once.
function asResponse(response: Response | undefined): Response {
  expect(response).toBeDefined()
  return response as Response
}

function jsonRequest(url: string, method: string, body: unknown) {
  return new Request(url, {
    method,
    headers: { "content-type": "application/json", origin: "http://localhost:3000" },
    body: JSON.stringify(body)
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  lockState.status = "active"
  lockState.enrollmentRemoved = false
  signInAs(STAFF)
  mocks.assertActorScope.mockResolvedValue({
    role: "user",
    permissions: { course_create: true, attendance_override: true },
    restrictedCourseIds: null
  })
})

describe("POST /api/courses — transaction-time scope (E L-3 / L8)", () => {
  const courseBody = {
    name: "測試課程",
    dayOfWeek: 1,
    startTime: "08:00",
    endTime: "10:00",
    lateThresholdMinutes: 10
  }

  it("grants the new course when the transaction-time scope is restricted, even if the guard snapshot was not", async () => {
    signInAs({ ...STAFF, restrictedCourseIds: null })
    mocks.assertActorScope.mockResolvedValue({
      role: "user",
      permissions: { course_create: true },
      restrictedCourseIds: ["course-9"]
    })

    const response = asResponse(
      await createCourse(jsonRequest("http://localhost:3000/api/courses", "POST", courseBody))
    )

    expect(response.status).toBe(201)
    expect(mocks.courseAccessCreate).toHaveBeenCalledWith({
      data: { userId: "staff-1", courseId: "course-new" }
    })
  })

  it("does not grant the new course when the transaction-time scope is unrestricted", async () => {
    signInAs({ ...STAFF, restrictedCourseIds: ["old-course"] })
    mocks.assertActorScope.mockResolvedValue({
      role: "user",
      permissions: { course_create: true },
      restrictedCourseIds: null
    })

    const response = asResponse(
      await createCourse(jsonRequest("http://localhost:3000/api/courses", "POST", courseBody))
    )

    expect(response.status).toBe(201)
    expect(mocks.courseAccessCreate).not.toHaveBeenCalled()
  })
})

describe("PUT /api/attendance/[id] — voided re-check inside the transaction (E L-2)", () => {
  it("updates the record when the session is active (E-B1: wrong-id regression guard)", async () => {
    // 交易內重查若誤用 params.id（rec-1）查場次，id-aware mock 會回 null
    // 且鎖定讀取回空陣列，路由必須 404；正確用 existing.sessionId
    //（session-1）時才能更新成功。
    const { prisma } = await import("@/lib/prisma")
    vi.mocked(prisma.attendanceRecord.findUnique).mockResolvedValue({
      id: "rec-1",
      sessionId: "session-1",
      studentId: "student-1",
      attendedAt: new Date(),
      status: "on_time"
    } as never)

    const response = asResponse(
      await updateAttendance(
        jsonRequest("http://localhost:3000/api/attendance/rec-1", "PUT", {
          status: "late",
          reason: "補登"
        }),
        { params: Promise.resolve({ id: "rec-1" }) }
      )
    )

    expect(response.status).toBe(200)
    expect(mocks.attendanceRecordUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "rec-1" } })
    )
    expect(txQueryRaw).toHaveBeenCalled()
    const lockValues = txQueryRaw.mock.calls.flatMap((call) =>
      call.slice(1).filter((value) => typeof value === "string")
    )
    expect(lockValues).toContain("session-1")
    expect(lockValues).not.toContain("rec-1")
  })

  it("refuses to update a record when the session was voided after the outer check", async () => {
    lockState.status = "voided"
    // 更新路徑：既有紀錄存在，否則路由會走新增補登分支。
    const { prisma } = await import("@/lib/prisma")
    vi.mocked(prisma.attendanceRecord.findUnique).mockResolvedValue({
      id: "rec-1",
      sessionId: "session-1",
      studentId: "student-1",
      attendedAt: new Date(),
      status: "on_time"
    } as never)

    const response = asResponse(
      await updateAttendance(
        jsonRequest("http://localhost:3000/api/attendance/rec-1", "PUT", {
          status: "late",
          reason: "補登"
        }),
        { params: Promise.resolve({ id: "rec-1" }) }
      )
    )

    expect(response.status).toBe(404)
    expect(mocks.attendanceRecordUpdate).not.toHaveBeenCalled()
  })

  it("refuses a manual make-up when enrollment is removed inside the transaction (E Low-1)", async () => {
    // 新增補登分支：既有紀錄不存在，交易外選課檢查通過、交易內以 FOR SHARE
    // 重查時已被退選，必須拒絕寫入且不得建立紀錄。先把前案殘留的
    // findUnique mock 明確重設為 null，否則路由會走更新分支。
    const { prisma } = await import("@/lib/prisma")
    vi.mocked(prisma.attendanceRecord.findUnique).mockResolvedValue(null as never)
    lockState.enrollmentRemoved = true

    const response = asResponse(
      await updateAttendance(
        jsonRequest("http://localhost:3000/api/attendance/rec-1", "PUT", {
          sessionId: "session-1",
          studentId: "student-1",
          status: "late",
          reason: "補登"
        }),
        { params: Promise.resolve({ id: "rec-1" }) }
      )
    )

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: "學生未選修此課程" })
    expect(mocks.attendanceRecordCreate).not.toHaveBeenCalled()
  })
})

describe("POST /api/leave — voided re-check inside the transaction (E L-2)", () => {
  it("refuses to add leave when the session was voided after the outer check", async () => {
    lockState.status = "voided"

    const response = asResponse(
      await addLeave(
        jsonRequest("http://localhost:3000/api/leave", "POST", {
          sessionId: "session-1",
          studentId: "student-1",
          reason: "病假"
        })
      )
    )

    expect(response.status).toBe(404)
    expect(mocks.leaveRecordCreate).not.toHaveBeenCalled()
    expect(mocks.attendanceRecordUpsert).not.toHaveBeenCalled()
  })

  it("refuses to add leave when enrollment is removed inside the transaction (E Low-1)", async () => {
    // 交易外選課檢查通過、交易內以 FOR SHARE 重查時已被退選，必須拒絕寫入。
    lockState.enrollmentRemoved = true

    const response = asResponse(
      await addLeave(
        jsonRequest("http://localhost:3000/api/leave", "POST", {
          sessionId: "session-1",
          studentId: "student-1",
          reason: "病假"
        })
      )
    )

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: "學生未選修此課程" })
    expect(mocks.leaveRecordCreate).not.toHaveBeenCalled()
    expect(mocks.attendanceRecordUpsert).not.toHaveBeenCalled()
  })
})
