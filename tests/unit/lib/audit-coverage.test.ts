import { readFileSync } from "node:fs"
import path from "node:path"
import { beforeEach, describe, expect, it, vi } from "vitest"

// 稽核全覆蓋的迴歸測試：
// 1. 事件清單（單一事實來源）與顯示標籤齊全，API 篩選清單由同一來源衍生。
// 2. 先前完全沒有稽核的異動（刪除學生、關閉場次、永久刪除課程）在 handler 層確實寫入稽核。
// 3. 學生匯入的逐列資料庫失敗彙總為一筆 ErrorEvent，並寫入一筆匯入摘要稽核。

const mocks = vi.hoisted(() => ({
  audit: vi.fn(async () => ({})),
  bestEffort: vi.fn(async () => ({})),
  recordError: vi.fn(async () => {}),
  auth: vi.fn(async () => ({
    user: { id: "admin-1", email: "admin@example.test", name: "Admin", role: "admin" }
  })),
  tx: {
    // 交易內重查操作者列時先以 FOR UPDATE 鎖列（E-B2）：假交易也要提供
    // $queryRaw，回傳一列表示使用者存在。
    $queryRaw: vi.fn(async () => [{ id: "admin-1" }]),
    user: { findUnique: vi.fn(), count: vi.fn(), delete: vi.fn() },
    student: { findUnique: vi.fn(), delete: vi.fn() },
    course: { findUnique: vi.fn(), delete: vi.fn() },
    attendanceSession: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      deleteMany: vi.fn()
    },
    attendanceRecord: { deleteMany: vi.fn() },
    leaveRecord: { deleteMany: vi.fn() },
    courseEnrollment: { deleteMany: vi.fn() },
    session: { deleteMany: vi.fn() },
    account: { deleteMany: vi.fn() }
  },
  prisma: {
    attendanceSession: { findUnique: vi.fn() },
    student: { create: vi.fn() },
    $transaction: vi.fn()
  }
}))

vi.mock("@/lib/audit", () => ({
  withAuditTransaction: vi.fn(async (run: (tx: unknown, audit: unknown) => unknown) =>
    run(mocks.tx, mocks.audit)
  ),
  writeAuditLog: vi.fn(async () => ({})),
  writeAuditLogBestEffort: mocks.bestEffort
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
vi.mock("@/lib/error-events", () => ({ recordErrorEvent: mocks.recordError }))
vi.mock("@/lib/course-lifecycle", () => ({
  lockCourse: vi.fn(async () => ({
    id: "course-1",
    name: "光學概論",
    dayOfWeek: 3,
    startTime: "09:00",
    endTime: "12:00",
    lateThresholdMinutes: 10,
    status: "archived"
  })),
  lockAttendanceSession: vi.fn(async () => ({ status: "active" }))
}))
vi.mock("@/lib/ragic-sync", () => ({
  safelyFinalizeSessionRagicSync: vi.fn(async () => {})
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
vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }))

import { DELETE as deleteCourse } from "@/app/api/courses/[id]/route"
import { POST as closeSession } from "@/app/api/sessions/[id]/close/route"

// Route handler 在 Next 型別下可能回傳 Response | undefined；測試統一在此收斂。
function ensureResponse(response: Response | undefined): Response {
  expect(response).toBeDefined()
  return response as Response
}

import { DELETE as deleteStudent } from "@/app/api/students/[id]/route"
import { POST as importStudents } from "@/app/api/students/import/route"
import { eventLabel } from "@/lib/audit-log-format"
import { AUDIT_EVENT_TYPES } from "@/types"

const NEW_EVENT_TYPES = [
  "course_create",
  "course_update",
  "course_archive",
  "course_delete",
  "student_create",
  "student_delete",
  "student_import",
  "student_update",
  "enrollment_add",
  "enrollment_remove",
  "session_closed",
  "session_expired",
  "auth_login",
  "auth_logout",
  "session_revoke",
  "audit_log_view",
  "error_log_view"
]

beforeEach(() => {
  vi.clearAllMocks()
  for (const model of Object.values(mocks.tx)) {
    for (const fn of Object.values(model)) {
      if (typeof fn === "function" && "mockResolvedValue" in fn) {
        ;(fn as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 0 })
      }
    }
  }
  mocks.tx.user.findUnique.mockResolvedValue({ role: "admin" })
  mocks.tx.user.count.mockResolvedValue(3)
})

describe("audit event type coverage", () => {
  it("includes every new event type in the single source of truth", () => {
    for (const type of NEW_EVENT_TYPES) {
      expect(AUDIT_EVENT_TYPES).toContain(type)
    }
    expect(AUDIT_EVENT_TYPES).toHaveLength(38)
    expect(new Set(AUDIT_EVENT_TYPES).size).toBe(AUDIT_EVENT_TYPES.length)
  })

  it("has a zh and en display label for every event type", () => {
    for (const type of AUDIT_EVENT_TYPES) {
      expect(eventLabel(type, "zh-Hant")).not.toBe(type)
      expect(eventLabel(type, "en")).not.toBe(type)
    }
  })

  it("derives the audit-log API filter list from the same source of truth", () => {
    const source = readFileSync(
      path.resolve(__dirname, "../../../src/app/api/audit-logs/route.ts"),
      "utf8"
    )
    expect(source).toContain("new Set(AUDIT_EVENT_TYPES)")
  })
})

describe("new audit hooks", () => {
  it("writes a student_delete audit inside the delete-student transaction", async () => {
    mocks.tx.student.findUnique.mockResolvedValue({
      id: "stu-1",
      studentCode: "A001",
      name: "王小明",
      googleEmail: "a@example.test",
      userId: "user-1",
      user: { role: "student" }
    })
    const response = ensureResponse(
      await deleteStudent(
        new Request("http://localhost:3000/api/students/stu-1?confirmed=true", {
          method: "DELETE"
        }),
        { params: Promise.resolve({ id: "stu-1" }) }
      )
    )
    expect(response.status).toBe(200)
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "student_delete",
        target: expect.objectContaining({ studentId: "stu-1", studentCode: "A001" })
      })
    )
    expect(mocks.tx.student.delete).toHaveBeenCalled()
  })

  it("writes a course_delete audit inside the permanent-delete transaction", async () => {
    mocks.tx.attendanceSession.findMany.mockResolvedValue([{ id: "sess-1" }])
    const response = ensureResponse(
      await deleteCourse(
        new Request("http://localhost:3000/api/courses/course-1?permanent=true", {
          method: "DELETE"
        }),
        { params: Promise.resolve({ id: "course-1" }) }
      )
    )
    expect(response.status).toBe(200)
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "course_delete",
        target: expect.objectContaining({ courseId: "course-1", sessionCount: 1 })
      })
    )
    expect(mocks.tx.course.delete).toHaveBeenCalled()
  })

  it("writes a session_closed audit when a session is closed", async () => {
    mocks.prisma.attendanceSession.findUnique.mockResolvedValue({ courseId: "course-1" })
    mocks.tx.attendanceSession.findUnique.mockResolvedValue({ status: "active" })
    const response = ensureResponse(
      await closeSession(
        new Request("http://localhost:3000/api/sessions/sess-1/close", { method: "POST" }),
        {
          params: Promise.resolve({ id: "sess-1" })
        }
      )
    )
    expect(response.status).toBe(200)
    expect(mocks.tx.attendanceSession.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "closed" } })
    )
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "session_closed",
        target: expect.objectContaining({ sessionId: "sess-1", courseId: "course-1" }),
        newValue: { status: "closed" }
      })
    )
  })

  it("aggregates per-row import DB failures into one ErrorEvent and one summary audit", async () => {
    mocks.prisma.$transaction.mockImplementation(async (run: (tx: unknown) => unknown) =>
      run({
        // 交易內重查操作者列時先以 FOR UPDATE 鎖列（E-B2）。
        $queryRaw: vi.fn(async () => [{ id: "admin-1" }]),
        user: mocks.tx.user,
        student: {
          create: vi.fn(async (args: { data: { studentCode: string | null } }) => {
            if (args.data.studentCode === "DUP001") {
              throw Object.assign(new Error("unique"), { code: "P2002" })
            }
            return { id: `stu-${args.data.studentCode}` }
          })
        },
        courseEnrollment: { create: vi.fn(async () => ({})) }
      })
    )
    const form = new FormData()
    form.set(
      "file",
      new File(["學號,姓名,Google Email\nOK001,學生甲,\nDUP001,學生乙,"], "students.csv", {
        type: "text/csv"
      })
    )
    const response = ensureResponse(
      await importStudents(
        new Request("http://localhost:3000/api/students/import", { method: "POST", body: form })
      )
    )
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.successCount).toBe(1)
    expect(body.skipCount).toBe(1)
    expect(mocks.recordError).toHaveBeenCalledTimes(1)
    expect(mocks.recordError).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "VALIDATION_ERROR",
        detail: expect.objectContaining({ failedCount: 1 })
      })
    )
    expect(mocks.bestEffort).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "student_import",
        target: expect.objectContaining({ createdCount: 1, failedCount: 1, totalRows: 2 })
      })
    )
  })
})
