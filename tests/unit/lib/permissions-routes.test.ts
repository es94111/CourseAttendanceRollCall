import { beforeEach, describe, expect, it, vi } from "vitest"

// 細粒度權限在路由層的迴歸測試：
// 1. student 角色不得呼叫任何後台路由（403）。
// 2. user 角色依「預設＋覆寫」決定每個操作是否放行（403 為伺服器端強制，非前端隱藏）。
// 3. 受課程存取限制的使用者存取清單外課程時得到與不存在相同的 404（不可列舉）。
// 4. 權限設定 API 僅管理員可用（使用者連自己的權限都不能改），且異動寫入稽核。

const mocks = vi.hoisted(() => ({
  audit: vi.fn(async () => ({})),
  auth: vi.fn(),
  tx: {
    // 交易內重查操作者列時先以 FOR UPDATE 鎖列（E-B2）：假交易也要提供
    // $queryRaw，回傳一列表示使用者存在。
    $queryRaw: vi.fn(async () => [{ id: "user-1" }]),
    user: { findUnique: vi.fn(), update: vi.fn(async () => ({})) },
    course: {
      create: vi.fn(),
      findMany: vi.fn(async () => [] as Array<{ id: string }>)
    },
    student: {
      create: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(async () => ({}))
    },
    courseEnrollment: {
      findMany: vi.fn(async () => [] as Array<{ courseId: string }>),
      deleteMany: vi.fn(async () => ({ count: 0 }))
    },
    attendanceSession: {
      findMany: vi.fn(async () => [] as Array<{ courseId: string }>)
    },
    attendanceRecord: {
      deleteMany: vi.fn(async () => ({ count: 0 })),
      updateMany: vi.fn(async () => ({ count: 0 }))
    },
    leaveRecord: { deleteMany: vi.fn(async () => ({ count: 0 })) },
    userPermission: {
      findMany: vi.fn(async () => [] as Array<{ key: string; allowed: boolean }>),
      deleteMany: vi.fn(async () => ({ count: 0 })),
      upsert: vi.fn(async () => ({}))
    },
    courseAccess: {
      findMany: vi.fn(async () => [] as Array<{ courseId: string }>),
      deleteMany: vi.fn(async () => ({ count: 0 })),
      createMany: vi.fn(async () => ({ count: 0 })),
      create: vi.fn(async () => ({}))
    }
  },
  prisma: {
    user: {
      findUnique: vi.fn(async () => ({
        courseAccessRestricted: false,
        permissionOverrides: [] as Array<{ key: string; allowed: boolean }>,
        courseAccess: [] as Array<{ courseId: string }>
      }))
    },
    course: { findUnique: vi.fn() },
    attendanceSession: { findUnique: vi.fn() }
  }
}))

vi.mock("@/lib/audit", () => ({
  withAuditTransaction: vi.fn(async (run: (tx: unknown, audit: unknown) => unknown) =>
    run(mocks.tx, mocks.audit)
  ),
  writeAuditLog: vi.fn(async () => ({})),
  writeAuditLogBestEffort: vi.fn(async () => ({}))
}))
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }))
vi.mock("@/lib/auth", () => ({ auth: mocks.auth }))
vi.mock("@/lib/connection-access", () => ({
  checkConnectionAccess: vi.fn(async () => ({
    allowed: true,
    reason: null,
    rule: null,
    identity: { ipAddress: null, ipCountry: null, userAgent: null }
  }))
}))
vi.mock("@/lib/error-events", () => ({ recordErrorEvent: vi.fn(async () => {}) }))
vi.mock("@/lib/course-lifecycle", () => ({
  lockCourse: vi.fn(async () => null),
  lockAttendanceSession: vi.fn(async () => ({ status: "active" }))
}))
vi.mock("@/lib/ragic-sync", () => ({
  safelyFinalizeSessionRagicSync: vi.fn(async () => {}),
  safelyEnqueueExistingSessionRagicSync: vi.fn(async () => {}),
  safelyEnqueueRagicSync: vi.fn(async () => {}),
  safelyResyncStudentRagicSync: vi.fn(async () => {})
}))
vi.mock("@/lib/request-security", () => ({
  hasTrustedRequestOrigin: () => true,
  readBoundedJsonBody: async (request: Request) => JSON.parse(await request.text()),
  assertMultipartRequest: () => {},
  RequestSecurityError: class RequestSecurityError extends Error {
    status = 400
  }
}))
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  auditLogger: { info: vi.fn(), error: vi.fn() }
}))
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ origin: "http://localhost:3000" }))
}))

import { GET as getCourse } from "@/app/api/courses/[id]/route"
import { POST as createCourse } from "@/app/api/courses/route"
import { POST as closeSession } from "@/app/api/sessions/[id]/close/route"
import { DELETE as deleteStudentData } from "@/app/api/students/[id]/data/route"
import { DELETE as deleteStudent, PATCH as updateStudent } from "@/app/api/students/[id]/route"
import { POST as createStudent } from "@/app/api/students/route"
import { PUT as updatePermissions } from "@/app/api/users/[id]/permissions/route"

function ensureResponse(response: Response | undefined): Response {
  expect(response).toBeDefined()
  return response as Response
}

interface StaffContextInput {
  permissionOverrides?: Array<{ key: string; allowed: boolean }>
  courseAccessRestricted?: boolean
  courseAccess?: Array<{ courseId: string }>
}

function staffContextRow(context: StaffContextInput = {}) {
  return {
    courseAccessRestricted: context.courseAccessRestricted ?? false,
    permissionOverrides: context.permissionOverrides ?? [],
    courseAccess: context.courseAccess ?? []
  }
}

// 交易內重查到的權限。預設與路由守衛讀到的相同；setTransactionStaffContext 可單獨
// 改寫，模擬「守衛通過之後、交易開始之前」權限被管理員收回。
let transactionStaffContext = staffContextRow()

function setStaffContext(context: StaffContextInput) {
  mocks.prisma.user.findUnique.mockResolvedValue(staffContextRow(context))
  transactionStaffContext = staffContextRow(context)
}

function setTransactionStaffContext(context: StaffContextInput) {
  transactionStaffContext = staffContextRow(context)
}

function signInAs(user: { id: string; email: string; role: string }) {
  mocks.auth.mockResolvedValue({ user: { name: "Tester", ...user } })
}

function jsonRequest(path: string, body: unknown) {
  return new Request(`http://localhost:3000${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  })
}

const coursePayload = {
  name: "光學概論",
  dayOfWeek: 3,
  startTime: "09:00",
  endTime: "12:00",
  lateThresholdMinutes: 10
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.prisma.user.findUnique.mockResolvedValue(staffContextRow())
  transactionStaffContext = staffContextRow()
  mocks.tx.course.create.mockImplementation(async ({ data }: any) => ({
    id: "course-new",
    ...data,
    status: "active",
    createdAt: new Date()
  }))
  mocks.tx.student.create.mockImplementation(async ({ data }: any) => ({
    id: "student-new",
    ...data,
    createdAt: new Date(),
    updatedAt: new Date()
  }))
  mocks.tx.user.findUnique.mockImplementation(async ({ where }: any) => {
    if (where.id === "admin-1")
      return {
        id: "admin-1",
        email: "admin@example.test",
        role: "admin",
        ...transactionStaffContext
      }
    if (where.id === "user-1")
      return {
        id: "user-1",
        email: "staff@example.test",
        role: "user",
        ...transactionStaffContext
      }
    if (where.id === "target-admin")
      return { id: "target-admin", email: "boss@example.test", role: "admin" }
    if (where.id === "target-user")
      return {
        id: "target-user",
        email: "staff@example.test",
        role: "user",
        courseAccessRestricted: false
      }
    return null
  })
})

describe("course creation guard", () => {
  it("rejects students with 403", async () => {
    signInAs({ id: "stu-1", email: "student@example.test", role: "student" })
    const response = ensureResponse(await createCourse(jsonRequest("/api/courses", coursePayload)))
    expect(response.status).toBe(403)
  })

  it("allows a standard user by default (course_create default on)", async () => {
    signInAs({ id: "user-1", email: "staff@example.test", role: "user" })
    const response = ensureResponse(await createCourse(jsonRequest("/api/courses", coursePayload)))
    expect(response.status).toBe(201)
  })

  it("rejects a user whose admin disabled course_create", async () => {
    signInAs({ id: "user-1", email: "staff@example.test", role: "user" })
    setStaffContext({ permissionOverrides: [{ key: "course_create", allowed: false }] })
    const response = ensureResponse(await createCourse(jsonRequest("/api/courses", coursePayload)))
    expect(response.status).toBe(403)
    expect(mocks.tx.course.create).not.toHaveBeenCalled()
  })

  it("allows admins without any stored overrides", async () => {
    signInAs({ id: "admin-1", email: "admin@example.test", role: "admin" })
    const response = ensureResponse(await createCourse(jsonRequest("/api/courses", coursePayload)))
    expect(response.status).toBe(201)
  })
})

describe("course access restriction", () => {
  const storedCourse = {
    id: "course-1",
    name: "光學概論",
    dayOfWeek: 3,
    startTime: "09:00",
    endTime: "12:00",
    lateThresholdMinutes: 10,
    status: "active",
    createdAt: new Date(),
    _count: { enrollments: 0 },
    enrollments: [],
    sessions: []
  }

  it("returns the same 404 for a restricted course as for a missing one", async () => {
    signInAs({ id: "user-1", email: "staff@example.test", role: "user" })
    setStaffContext({ courseAccessRestricted: true, courseAccess: [{ courseId: "course-2" }] })
    mocks.prisma.course.findUnique.mockResolvedValue(storedCourse)
    const response = ensureResponse(
      await getCourse(new Request("http://localhost:3000/api/courses/course-1"), {
        params: Promise.resolve({ id: "course-1" })
      })
    )
    expect(response.status).toBe(404)
    const body = await response.json()
    expect(body.error).toBe("課程不存在")
    expect(mocks.prisma.course.findUnique).not.toHaveBeenCalled()
  })

  it("allows reading a course inside the restriction list", async () => {
    signInAs({ id: "user-1", email: "staff@example.test", role: "user" })
    setStaffContext({ courseAccessRestricted: true, courseAccess: [{ courseId: "course-1" }] })
    mocks.prisma.course.findUnique.mockResolvedValue(storedCourse)
    const response = ensureResponse(
      await getCourse(new Request("http://localhost:3000/api/courses/course-1"), {
        params: Promise.resolve({ id: "course-1" })
      })
    )
    expect(response.status).toBe(200)
  })

  it("hides another course's session from a restricted user on nested routes", async () => {
    signInAs({ id: "user-1", email: "staff@example.test", role: "user" })
    setStaffContext({ courseAccessRestricted: true, courseAccess: [{ courseId: "course-1" }] })
    mocks.prisma.attendanceSession.findUnique.mockResolvedValue({ courseId: "course-9" })
    const response = ensureResponse(
      await closeSession(
        new Request("http://localhost:3000/api/sessions/sess-9/close", {
          method: "POST"
        }),
        { params: Promise.resolve({ id: "sess-9" }) }
      )
    )
    expect(response.status).toBe(404)
  })

  it("rejects closing a session when session_close was disabled by an admin", async () => {
    signInAs({ id: "user-1", email: "staff@example.test", role: "user" })
    setStaffContext({ permissionOverrides: [{ key: "session_close", allowed: false }] })
    const response = ensureResponse(
      await closeSession(
        new Request("http://localhost:3000/api/sessions/sess-1/close", {
          method: "POST"
        }),
        { params: Promise.resolve({ id: "sess-1" }) }
      )
    )
    expect(response.status).toBe(403)
  })
})

describe("student creation guard", () => {
  it("rejects a user whose admin disabled student_create", async () => {
    signInAs({ id: "user-1", email: "staff@example.test", role: "user" })
    setStaffContext({ permissionOverrides: [{ key: "student_create", allowed: false }] })
    const response = ensureResponse(
      await createStudent(
        jsonRequest("/api/students", { name: "王小明", studentCode: "A001", googleEmail: "" })
      )
    )
    expect(response.status).toBe(403)
    expect(mocks.tx.student.create).not.toHaveBeenCalled()
  })
})

describe("student mutations under course access restriction", () => {
  const storedStudent = {
    id: "student-1",
    studentCode: "A001",
    name: "王小明",
    googleEmail: "ming@example.test",
    userId: null,
    user: null
  }
  const studentPayload = { name: "王小明", studentCode: "A001", googleEmail: "other@example.test" }

  function patchRequest() {
    return new Request("http://localhost:3000/api/students/student-1", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(studentPayload)
    })
  }

  function deleteRequest(path: string) {
    return new Request(`http://localhost:3000${path}?confirmed=true`, { method: "DELETE" })
  }

  const routeParams = { params: Promise.resolve({ id: "student-1" }) }

  function signInAsRestrictedStaff(options: { canDelete?: boolean } = {}) {
    const overrides = options.canDelete ? [{ key: "student_delete", allowed: true }] : []
    signInAs({ id: "user-1", email: "staff@example.test", role: "user" })
    setStaffContext({
      permissionOverrides: overrides,
      courseAccessRestricted: true,
      courseAccess: [{ courseId: "course-1" }]
    })
  }

  beforeEach(() => {
    mocks.tx.student.findUnique.mockResolvedValue(storedStudent)
    mocks.tx.student.update.mockImplementation(async ({ data }: any) => ({
      ...storedStudent,
      ...data
    }))
    mocks.tx.courseEnrollment.findMany.mockResolvedValue([])
    mocks.tx.attendanceSession.findMany.mockResolvedValue([])
    mocks.tx.userPermission.findMany.mockResolvedValue([])
  })

  it("rejects editing a student who only belongs to a course outside the list", async () => {
    signInAsRestrictedStaff()
    mocks.tx.courseEnrollment.findMany.mockResolvedValue([{ courseId: "course-9" }])
    const response = ensureResponse(await updateStudent(patchRequest(), routeParams))
    expect(response.status).toBe(403)
    // 不可改寫其他課程學生的 Google 綁定。
    expect(mocks.tx.student.update).not.toHaveBeenCalled()
    expect(mocks.audit).not.toHaveBeenCalled()
  })

  it("allows editing a student whose courses are all accessible", async () => {
    signInAsRestrictedStaff()
    mocks.tx.courseEnrollment.findMany.mockResolvedValue([{ courseId: "course-1" }])
    const response = ensureResponse(await updateStudent(patchRequest(), routeParams))
    expect(response.status).toBe(200)
    expect(mocks.tx.student.update).toHaveBeenCalledTimes(1)
  })

  it("rejects editing after enrolling another course's student into an own course", async () => {
    // 受限使用者可自行把任何既有學生加入自己的課程；加選後仍不得改寫該學生的
    // 姓名、學號與 Google 綁定，否則範圍檢查等於沒有。
    signInAsRestrictedStaff()
    mocks.tx.courseEnrollment.findMany.mockResolvedValue([
      { courseId: "course-9" },
      { courseId: "course-1" }
    ])
    const response = ensureResponse(await updateStudent(patchRequest(), routeParams))
    expect(response.status).toBe(403)
    expect(mocks.tx.student.update).not.toHaveBeenCalled()
    expect(mocks.audit).not.toHaveBeenCalled()
  })

  it("rejects editing a student who only has history left in another course", async () => {
    signInAsRestrictedStaff()
    mocks.tx.courseEnrollment.findMany.mockResolvedValue([{ courseId: "course-1" }])
    mocks.tx.attendanceSession.findMany.mockResolvedValue([{ courseId: "course-9" }])
    const response = ensureResponse(await updateStudent(patchRequest(), routeParams))
    expect(response.status).toBe(403)
    expect(mocks.tx.student.update).not.toHaveBeenCalled()
  })

  it("blocks an edit when course access was revoked after the route guard passed", async () => {
    signInAsRestrictedStaff()
    mocks.tx.courseEnrollment.findMany.mockResolvedValue([{ courseId: "course-1" }])
    // 守衛讀到的仍是舊清單（含 course-1）；交易內重查時管理員已收回所有課程。
    setTransactionStaffContext({ courseAccessRestricted: true, courseAccess: [] })
    const response = ensureResponse(await updateStudent(patchRequest(), routeParams))
    expect(response.status).toBe(403)
    expect(mocks.tx.student.update).not.toHaveBeenCalled()
    expect(mocks.audit).not.toHaveBeenCalled()
  })

  it("blocks an edit when student_update was revoked after the route guard passed", async () => {
    signInAsRestrictedStaff()
    mocks.tx.courseEnrollment.findMany.mockResolvedValue([{ courseId: "course-1" }])
    setTransactionStaffContext({
      permissionOverrides: [{ key: "student_update", allowed: false }],
      courseAccessRestricted: true,
      courseAccess: [{ courseId: "course-1" }]
    })
    const response = ensureResponse(await updateStudent(patchRequest(), routeParams))
    expect(response.status).toBe(403)
    expect(mocks.tx.student.findUnique).not.toHaveBeenCalled()
    expect(mocks.tx.student.update).not.toHaveBeenCalled()
  })

  it("blocks a delete when the remaining course access was revoked mid-request", async () => {
    signInAsRestrictedStaff({ canDelete: true })
    mocks.tx.courseEnrollment.findMany.mockResolvedValue([{ courseId: "course-1" }])
    setTransactionStaffContext({
      permissionOverrides: [{ key: "student_delete", allowed: true }],
      courseAccessRestricted: true,
      courseAccess: [{ courseId: "course-9" }]
    })
    const response = ensureResponse(
      await deleteStudent(deleteRequest("/api/students/student-1"), routeParams)
    )
    expect(response.status).toBe(403)
    expect(mocks.tx.student.delete).not.toHaveBeenCalled()
    expect(mocks.tx.attendanceRecord.deleteMany).not.toHaveBeenCalled()
  })

  it("does not run the scope lookup for unrestricted staff", async () => {
    signInAs({ id: "user-1", email: "staff@example.test", role: "user" })
    mocks.tx.courseEnrollment.findMany.mockResolvedValue([{ courseId: "course-9" }])
    const response = ensureResponse(await updateStudent(patchRequest(), routeParams))
    expect(response.status).toBe(200)
    expect(mocks.tx.courseEnrollment.findMany).not.toHaveBeenCalled()
  })

  it("rejects deleting a student who still has records in another course", async () => {
    signInAsRestrictedStaff({ canDelete: true })
    mocks.tx.courseEnrollment.findMany.mockResolvedValue([{ courseId: "course-1" }])
    mocks.tx.attendanceSession.findMany.mockResolvedValue([{ courseId: "course-9" }])
    const response = ensureResponse(
      await deleteStudent(deleteRequest("/api/students/student-1"), routeParams)
    )
    expect(response.status).toBe(403)
    expect(mocks.tx.attendanceRecord.deleteMany).not.toHaveBeenCalled()
    expect(mocks.tx.student.delete).not.toHaveBeenCalled()
  })

  it("allows deleting a student whose data is entirely inside the list", async () => {
    signInAsRestrictedStaff({ canDelete: true })
    mocks.tx.courseEnrollment.findMany.mockResolvedValue([{ courseId: "course-1" }])
    mocks.tx.attendanceSession.findMany.mockResolvedValue([{ courseId: "course-1" }])
    const response = ensureResponse(
      await deleteStudent(deleteRequest("/api/students/student-1"), routeParams)
    )
    expect(response.status).toBe(200)
    expect(mocks.tx.student.delete).toHaveBeenCalledWith({ where: { id: "student-1" } })
  })

  it("rejects anonymizing a student who is also enrolled in another course", async () => {
    signInAsRestrictedStaff({ canDelete: true })
    mocks.tx.courseEnrollment.findMany.mockResolvedValue([
      { courseId: "course-1" },
      { courseId: "course-9" }
    ])
    const response = ensureResponse(
      await deleteStudentData(deleteRequest("/api/students/student-1/data"), routeParams)
    )
    expect(response.status).toBe(403)
    expect(mocks.tx.student.update).not.toHaveBeenCalled()
    expect(mocks.tx.attendanceRecord.updateMany).not.toHaveBeenCalled()
  })
})

describe("permissions management API", () => {
  const payload = {
    permissions: { course_create: false, course_delete: null },
    courseIds: ["course-1"]
  }

  function putRequest(targetId: string) {
    return new Request(`http://localhost:3000/api/users/${targetId}/permissions`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    })
  }

  it("rejects non-admin callers, including a user editing their own permissions", async () => {
    signInAs({ id: "target-user", email: "staff@example.test", role: "user" })
    const response = ensureResponse(
      await updatePermissions(putRequest("target-user"), {
        params: Promise.resolve({ id: "target-user" })
      })
    )
    expect(response.status).toBe(403)
    expect(mocks.tx.userPermission.upsert).not.toHaveBeenCalled()
  })

  it("rejects configuring permissions for an admin account", async () => {
    signInAs({ id: "admin-1", email: "admin@example.test", role: "admin" })
    const response = ensureResponse(
      await updatePermissions(putRequest("target-admin"), {
        params: Promise.resolve({ id: "target-admin" })
      })
    )
    expect(response.status).toBe(400)
  })

  it("rejects unknown course ids in the restriction list", async () => {
    signInAs({ id: "admin-1", email: "admin@example.test", role: "admin" })
    mocks.tx.course.findMany.mockResolvedValue([])
    const response = ensureResponse(
      await updatePermissions(putRequest("target-user"), {
        params: Promise.resolve({ id: "target-user" })
      })
    )
    expect(response.status).toBe(404)
    expect(mocks.tx.courseAccess.createMany).not.toHaveBeenCalled()
  })

  it("writes overrides and course access atomically with an audit entry", async () => {
    signInAs({ id: "admin-1", email: "admin@example.test", role: "admin" })
    mocks.tx.course.findMany.mockResolvedValue([{ id: "course-1" }])
    const response = ensureResponse(
      await updatePermissions(putRequest("target-user"), {
        params: Promise.resolve({ id: "target-user" })
      })
    )
    expect(response.status).toBe(200)
    expect(mocks.tx.userPermission.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId_key: { userId: "target-user", key: "course_create" } },
        update: { allowed: false }
      })
    )
    expect(mocks.tx.courseAccess.createMany).toHaveBeenCalledWith({
      data: [{ userId: "target-user", courseId: "course-1" }]
    })
    expect(mocks.tx.user.update).toHaveBeenCalledWith({
      where: { id: "target-user" },
      data: { courseAccessRestricted: true }
    })
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "user_permissions_update",
        target: { userId: "target-user", userEmail: "staff@example.test" }
      })
    )
    const body = await response.json()
    expect(body.permissions.course_create).toBe(false)
    expect(body.restrictedCourseIds).toEqual(["course-1"])
  })
})
