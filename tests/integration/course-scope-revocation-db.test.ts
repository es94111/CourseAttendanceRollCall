import { randomUUID } from "node:crypto"
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PrismaPg } from "@prisma/adapter-pg"
import { PrismaClient } from "@prisma/client"
import { Client } from "pg"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

// 以真實 PostgreSQL 驗證三件事：
// 1. 路由守衛通過之後、交易開始之前，管理員收回操作者的課程存取或權限鍵，
//    異動會在交易內被擋下，資料與稽核都不會留下任何變更。
// 2. 名冊的跨課程搜尋與「僅管理員可處理」判斷在實際 SQL 上的行為。
// 3. 事件暫存佇列分批寫入錯誤紀錄與封鎖稽核，重複處理同一批不會產生重複紀錄。

interface SessionUser {
  id: string
  email: string
  name: string
  role: string
}

const state = vi.hoisted(() => ({
  client: null as unknown as PrismaClient,
  sessionUser: null as SessionUser | null,
  // 路由守衛（requirePermission）通過後執行一次，用來模擬「檢查之後、寫入之前」的權限變更。
  afterGuard: null as (() => Promise<unknown>) | null
}))

vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy({}, { get: (_target, key) => Reflect.get(state.client, key) })
}))
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
  auditLogger: { error: vi.fn(), info: vi.fn() }
}))
vi.mock("@/lib/auth", () => ({
  auth: vi.fn(async () => (state.sessionUser ? { user: state.sessionUser } : null))
}))
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ origin: "http://localhost:3000" }))
}))
vi.mock("@/lib/connection-access", () => ({
  checkConnectionAccess: vi.fn(async () => ({
    allowed: true,
    reason: null,
    rule: null,
    identity: { ipAddress: null, ipCountry: null, userAgent: null }
  }))
}))
vi.mock("@/lib/request-security", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/request-security")>()),
  hasTrustedRequestOrigin: () => true
}))
vi.mock("@/lib/error-events", () => ({ recordErrorEvent: vi.fn(async () => undefined) }))
vi.mock("@/lib/ragic-sync", () => ({
  safelyFinalizeSessionRagicSync: vi.fn(async () => {}),
  safelyEnqueueExistingSessionRagicSync: vi.fn(async () => {}),
  safelyEnqueueRagicSync: vi.fn(async () => {}),
  safelyResyncStudentRagicSync: vi.fn(async () => {})
}))
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    requirePermission: async (key: Parameters<typeof actual.requirePermission>[0]) => {
      const result = await actual.requirePermission(key)
      if (!("response" in result)) {
        const hook = state.afterGuard
        state.afterGuard = null
        await hook?.()
      }
      return result
    }
  }
})

import { DELETE as removeEnrollment } from "@/app/api/courses/[id]/students/[studentId]/route"
import { POST as addEnrollment } from "@/app/api/courses/[id]/students/route"
import { GET as searchStudents } from "@/app/api/courses/[id]/students/search/route"
import { POST as closeSession } from "@/app/api/sessions/[id]/close/route"
import { DELETE as deleteStudent, PATCH as updateStudent } from "@/app/api/students/[id]/route"
import {
  enqueueSpooledEvent,
  flushEventSpool,
  newEventIdentity,
  resetEventSpoolForTests,
  type SpooledAuditLog,
  type SpooledErrorEvent
} from "@/lib/event-spool"
import {
  findStudentIdsOutsideCourseScope,
  STUDENT_DELETE_OUT_OF_SCOPE_MESSAGE,
  STUDENT_EDIT_OUT_OF_SCOPE_MESSAGE
} from "@/lib/student-scope"

const databaseUrl = process.env.RETENTION_TEST_DATABASE_URL
const schema = `course_scope_${randomUUID().replaceAll("-", "")}`
let owner: Client

async function settled(pending: Promise<Response | undefined>): Promise<Response> {
  const response = await pending
  if (!response) throw new Error("route handler returned no response")
  return response
}

function unique(prefix: string) {
  return `${prefix}-${randomUUID().slice(0, 8)}`
}

/** 建立一位受課程限制的助教：只能存取課程 A；另有一門無權存取的課程 B。 */
async function createScenario(options: { canDelete?: boolean } = {}) {
  const db = state.client
  const staff = await db.user.create({
    data: {
      email: `${unique("ta")}@example.test`,
      name: "助教",
      role: "user",
      courseAccessRestricted: true
    }
  })
  const course = (name: string) =>
    db.course.create({
      data: { name: unique(name), dayOfWeek: 1, startTime: "09:00", endTime: "12:00" }
    })
  const courseA = await course("課程A")
  const courseB = await course("課程B")
  await db.courseAccess.create({ data: { userId: staff.id, courseId: courseA.id } })
  if (options.canDelete) {
    await db.userPermission.create({
      data: { userId: staff.id, key: "student_delete", allowed: true }
    })
  }
  const student = await db.student.create({
    data: { name: "王小明", studentCode: unique("S") }
  })
  await db.courseEnrollment.create({ data: { studentId: student.id, courseId: courseA.id } })
  state.sessionUser = {
    id: staff.id,
    email: staff.email,
    name: "助教",
    role: "user"
  }
  return { staff, courseA, courseB, student }
}

/** 守衛通過後，管理員收回這位助教的所有課程存取（維持受限狀態）。 */
function revokeCourseAccessAfterGuard(staffId: string) {
  state.afterGuard = () => state.client.courseAccess.deleteMany({ where: { userId: staffId } })
}

function patchStudent(studentId: string, body: Record<string, unknown>) {
  return settled(
    updateStudent(
      new Request(`http://localhost:3000/api/students/${studentId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      }),
      { params: Promise.resolve({ id: studentId }) }
    )
  )
}

function removeStudent(studentId: string) {
  return settled(
    deleteStudent(
      new Request(`http://localhost:3000/api/students/${studentId}?confirmed=true`, {
        method: "DELETE"
      }),
      { params: Promise.resolve({ id: studentId }) }
    )
  )
}

function enroll(courseId: string, studentId: string) {
  return settled(
    addEnrollment(
      new Request(`http://localhost:3000/api/courses/${courseId}/students`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ studentId })
      }),
      { params: Promise.resolve({ id: courseId }) }
    )
  )
}

function unenroll(courseId: string, studentId: string) {
  return settled(
    removeEnrollment(
      new Request(`http://localhost:3000/api/courses/${courseId}/students/${studentId}`, {
        method: "DELETE"
      }),
      { params: Promise.resolve({ id: courseId, studentId }) }
    )
  )
}

function search(courseId: string, query: string) {
  const url = new URL(`http://localhost:3000/api/courses/${courseId}/students/search`)
  url.searchParams.set("q", query)
  return settled(searchStudents(new Request(url), { params: Promise.resolve({ id: courseId }) }))
}

function auditCount(actorId: string) {
  return state.client.auditLog.count({ where: { actorId } })
}

// 僅接受明確指定的測試資料庫；所有表都建立在獨立 schema，結束後移除。
describe.skipIf(!databaseUrl)("PostgreSQL course scope re-check and roster queries", () => {
  beforeAll(async () => {
    owner = new Client({ connectionString: databaseUrl })
    await owner.connect()
    await owner.query(`CREATE SCHEMA "${schema}"`)
    await owner.query(`SET search_path TO "${schema}"`)
    const root = new URL("../../prisma/migrations/", import.meta.url)
    for (const directory of readdirSync(root)
      .filter((name) => /^\d/.test(name))
      .sort()) {
      await owner.query(readFileSync(new URL(`${directory}/migration.sql`, root), "utf8"))
    }
    state.client = new PrismaClient({
      adapter: new PrismaPg(
        { connectionString: databaseUrl, options: `-c search_path=${schema}` },
        { schema }
      )
    })
  }, 60000)

  afterAll(async () => {
    await state.client?.$disconnect()
    if (owner) {
      await owner.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
      await owner.end()
    }
  })

  beforeEach(() => {
    state.sessionUser = null
    state.afterGuard = null
  })

  describe("student edit", () => {
    it("goes through while the course access is in place", async () => {
      const { staff, student } = await createScenario()

      const response = await patchStudent(student.id, {
        name: "王小明（更正）",
        studentCode: student.studentCode,
        googleEmail: ""
      })

      expect(response.status).toBe(200)
      const stored = await state.client.student.findUnique({ where: { id: student.id } })
      expect(stored?.name).toBe("王小明（更正）")
      expect(await auditCount(staff.id)).toBe(1)
    })

    it("is blocked when course access is revoked after the guard has passed", async () => {
      const { staff, student } = await createScenario()
      revokeCourseAccessAfterGuard(staff.id)

      const response = await patchStudent(student.id, {
        name: "不應該寫入",
        studentCode: student.studentCode,
        googleEmail: ""
      })

      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({
        error: STUDENT_EDIT_OUT_OF_SCOPE_MESSAGE,
        code: "FORBIDDEN"
      })
      // 守衛確實通過了（掛勾已執行），擋下異動的是交易內的重新檢查。
      expect(state.afterGuard).toBeNull()
      expect(await state.client.courseAccess.count({ where: { userId: staff.id } })).toBe(0)
      const stored = await state.client.student.findUnique({ where: { id: student.id } })
      expect(stored?.name).toBe("王小明")
      expect(await auditCount(staff.id)).toBe(0)
    })

    it("is blocked when the student_update permission is revoked after the guard", async () => {
      const { staff, student } = await createScenario()
      state.afterGuard = () =>
        state.client.userPermission.create({
          data: { userId: staff.id, key: "student_update", allowed: false }
        })

      const response = await patchStudent(student.id, {
        name: "不應該寫入",
        studentCode: student.studentCode,
        googleEmail: ""
      })

      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({ error: "權限不足" })
      const stored = await state.client.student.findUnique({ where: { id: student.id } })
      expect(stored?.name).toBe("王小明")
      expect(await auditCount(staff.id)).toBe(0)
    })

    it("is blocked when the account is demoted after the guard", async () => {
      const { staff, student } = await createScenario()
      state.afterGuard = () =>
        state.client.user.update({ where: { id: staff.id }, data: { role: "student" } })

      const response = await patchStudent(student.id, {
        name: "不應該寫入",
        studentCode: student.studentCode,
        googleEmail: ""
      })

      expect(response.status).toBe(403)
      const stored = await state.client.student.findUnique({ where: { id: student.id } })
      expect(stored?.name).toBe("王小明")
    })

    it("is blocked when the student gains an enrollment in another course after the guard", async () => {
      const { staff, courseB, student } = await createScenario()
      state.afterGuard = () =>
        state.client.courseEnrollment.create({
          data: { studentId: student.id, courseId: courseB.id }
        })

      const response = await patchStudent(student.id, {
        name: "不應該寫入",
        studentCode: student.studentCode,
        googleEmail: ""
      })

      expect(response.status).toBe(403)
      const stored = await state.client.student.findUnique({ where: { id: student.id } })
      expect(stored?.name).toBe("王小明")
      expect(await auditCount(staff.id)).toBe(0)
    })
  })

  describe("student delete", () => {
    it("goes through while the course access is in place", async () => {
      const { staff, student } = await createScenario({ canDelete: true })

      const response = await removeStudent(student.id)

      expect(response.status).toBe(200)
      expect(await state.client.student.findUnique({ where: { id: student.id } })).toBeNull()
      expect(await auditCount(staff.id)).toBe(1)
    })

    it("is blocked when course access is revoked after the guard has passed", async () => {
      const { staff, courseA, student } = await createScenario({ canDelete: true })
      revokeCourseAccessAfterGuard(staff.id)

      const response = await removeStudent(student.id)

      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({ error: STUDENT_DELETE_OUT_OF_SCOPE_MESSAGE })
      expect(await state.client.student.findUnique({ where: { id: student.id } })).not.toBeNull()
      expect(
        await state.client.courseEnrollment.count({
          where: { studentId: student.id, courseId: courseA.id }
        })
      ).toBe(1)
      expect(await auditCount(staff.id)).toBe(0)
    })
  })

  describe("course roster changes", () => {
    it("adds an existing student while the course access is in place", async () => {
      const { staff, courseA } = await createScenario()
      const other = await state.client.student.create({ data: { name: "陳小華" } })

      const response = await enroll(courseA.id, other.id)

      expect(response.status).toBe(201)
      expect(
        await state.client.courseEnrollment.count({
          where: { studentId: other.id, courseId: courseA.id }
        })
      ).toBe(1)
      expect(await auditCount(staff.id)).toBe(1)
    })

    it("does not add a student when course access is revoked after the guard", async () => {
      const { staff, courseA } = await createScenario()
      const other = await state.client.student.create({ data: { name: "陳小華" } })
      revokeCourseAccessAfterGuard(staff.id)

      const response = await enroll(courseA.id, other.id)

      // 與課程不存在相同的回應，不洩漏課程是否存在。
      expect(response.status).toBe(404)
      expect(await response.json()).toMatchObject({ error: "課程不存在" })
      expect(await state.client.courseEnrollment.count({ where: { studentId: other.id } })).toBe(0)
      expect(await auditCount(staff.id)).toBe(0)
    })

    it("does not remove a student when course access is revoked after the guard", async () => {
      const { staff, courseA, student } = await createScenario()
      revokeCourseAccessAfterGuard(staff.id)

      const response = await unenroll(courseA.id, student.id)

      expect(response.status).toBe(404)
      expect(
        await state.client.courseEnrollment.count({
          where: { studentId: student.id, courseId: courseA.id }
        })
      ).toBe(1)
      expect(await auditCount(staff.id)).toBe(0)
    })

    it("answers 404 when the student id to add does not exist", async () => {
      const { courseA } = await createScenario()
      const response = await enroll(courseA.id, "no-such-student")
      expect(response.status).toBe(404)
      expect(await response.json()).toMatchObject({ error: "學生不存在" })
    })
  })

  describe("roll-call session changes", () => {
    it("does not close a session when course access is revoked after the guard", async () => {
      const { staff, courseA } = await createScenario()
      const session = await state.client.attendanceSession.create({
        data: { courseId: courseA.id, officialStartTime: new Date(), createdBy: staff.id }
      })
      revokeCourseAccessAfterGuard(staff.id)

      const response = await settled(
        closeSession(
          new Request(`http://localhost:3000/api/sessions/${session.id}/close`, { method: "POST" }),
          { params: Promise.resolve({ id: session.id }) }
        )
      )

      expect(response.status).toBe(404)
      const stored = await state.client.attendanceSession.findUnique({ where: { id: session.id } })
      expect(stored?.status).toBe("active")
      expect(await auditCount(staff.id)).toBe(0)
    })
  })

  describe("cross-course student search", () => {
    it("finds students in other courses by name or student code and returns only name and code", async () => {
      const { courseA, courseB, student } = await createScenario()
      const tag = unique("Q")
      const elsewhere = await state.client.student.create({
        data: {
          name: `${tag}林小美`,
          studentCode: `${tag}-B009`,
          googleEmail: `${tag.toLowerCase()}@example.test`
        }
      })
      await state.client.courseEnrollment.create({
        data: { studentId: elsewhere.id, courseId: courseB.id }
      })
      // 已在本課程的學生不會出現在結果中。
      await state.client.student.update({
        where: { id: student.id },
        data: { name: `${tag}王小明` }
      })

      const byName = await (await search(courseA.id, `${tag}林`)).json()
      expect(byName).toEqual({
        results: [{ id: elsewhere.id, studentCode: `${tag}-B009`, name: `${tag}林小美` }],
        hasMore: false
      })

      // 學號不分大小寫。
      const byCode = await (await search(courseA.id, `${tag.toLowerCase()}-b009`)).json()
      expect(byCode.results.map((row: { id: string }) => row.id)).toEqual([elsewhere.id])

      const everyoneWithTag = await (await search(courseA.id, tag)).json()
      expect(everyoneWithTag.results.map((row: { id: string }) => row.id)).toEqual([elsewhere.id])
    })

    it("matches a one-character name or student code exactly", async () => {
      const { courseA } = await createScenario()
      const studentByName = await state.client.student.create({ data: { name: "葉" } })
      const studentByCode = await state.client.student.create({
        data: { name: "熊同學", studentCode: "Q" }
      })
      const studentWithLiteralCode = await state.client.student.create({
        data: { name: "趙同學", studentCode: "%" }
      })
      await state.client.student.create({
        data: { name: "葉同學", studentCode: "Q1" }
      })

      for (const [query, student] of [
        ["葉", studentByName],
        ["q", studentByCode],
        ["%", studentWithLiteralCode]
      ] as const) {
        const response = await search(courseA.id, query)
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({
          results: [{ id: student.id, studentCode: student.studentCode, name: student.name }],
          hasMore: false
        })
      }
    })

    it("treats % and _ as literal characters instead of wildcards", async () => {
      const { courseA } = await createScenario()
      const tag = unique("W")
      const literal = await state.client.student.create({
        data: { name: `${tag}甲`, studentCode: `${tag}_A%1` }
      })
      await state.client.student.create({
        data: { name: `${tag}乙`, studentCode: `${tag}XAY1` }
      })

      const underscore = await (await search(courseA.id, `${tag}_A`)).json()
      expect(underscore.results.map((row: { id: string }) => row.id)).toEqual([literal.id])

      const percent = await (await search(courseA.id, `${tag}_A%1`)).json()
      expect(percent.results.map((row: { id: string }) => row.id)).toEqual([literal.id])

      // 若萬用字元生效，「%%」會比對到所有學生。
      const wildcardOnly = await (await search(courseA.id, "%%")).json()
      expect(wildcardOnly.results).toEqual([])
    })

    it("returns at most 20 students and reports that more exist", async () => {
      const { courseA } = await createScenario()
      const tag = unique("M")
      await state.client.student.createMany({
        data: Array.from({ length: 23 }, (_, index) => ({
          name: `${tag}學生${index}`,
          studentCode: `${tag}-${String(index).padStart(2, "0")}`
        }))
      })

      const body = await (await search(courseA.id, tag)).json()
      expect(body.results).toHaveLength(20)
      expect(body.hasMore).toBe(true)
      expect(body.results[0].studentCode).toBe(`${tag}-00`)
    })
  })

  describe("students only an administrator may edit", () => {
    it("flags students with enrollments or records outside the caller's courses", async () => {
      const { staff, courseA, courseB, student } = await createScenario()
      const enrolledElsewhere = await state.client.student.create({ data: { name: "跨課選修" } })
      const leaveElsewhere = await state.client.student.create({ data: { name: "他課請假" } })
      const attendedElsewhere = await state.client.student.create({ data: { name: "他課出席" } })
      await state.client.courseEnrollment.createMany({
        data: [enrolledElsewhere, leaveElsewhere, attendedElsewhere].map((item) => ({
          studentId: item.id,
          courseId: courseA.id
        }))
      })
      await state.client.courseEnrollment.create({
        data: { studentId: enrolledElsewhere.id, courseId: courseB.id }
      })
      // 已退選但仍留有紀錄：請假紀錄與出席紀錄都算。
      const sessionB = await state.client.attendanceSession.create({
        data: { courseId: courseB.id, officialStartTime: new Date(), status: "closed" }
      })
      await state.client.leaveRecord.create({
        data: {
          studentId: leaveElsewhere.id,
          sessionId: sessionB.id,
          reason: "病假",
          createdBy: staff.id
        }
      })
      await state.client.attendanceRecord.create({
        data: { studentId: attendedElsewhere.id, sessionId: sessionB.id, status: "on_time" }
      })

      const flagged = await findStudentIdsOutsideCourseScope(state.client, [courseA.id], {
        enrollments: { some: { courseId: courseA.id } }
      })

      expect([...flagged].sort()).toEqual(
        [enrolledElsewhere.id, leaveElsewhere.id, attendedElsewhere.id].sort()
      )
      expect(flagged.has(student.id)).toBe(false)
    })
  })

  describe("event spool", () => {
    let directory: string
    const previousDirectory = process.env.EVENT_SPOOL_DIR

    beforeEach(() => {
      directory = mkdtempSync(join(tmpdir(), "rollcall-spool-db-"))
      process.env.EVENT_SPOOL_DIR = directory
      resetEventSpoolForTests()
    })

    afterEach(() => {
      resetEventSpoolForTests()
      process.env.EVENT_SPOOL_DIR = previousDirectory
      rmSync(directory, { recursive: true, force: true })
    })

    function errorEvent(message: string): SpooledErrorEvent {
      return {
        ...newEventIdentity(),
        code: "AUTH_REQUIRED",
        severity: "info",
        httpStatus: 401,
        message,
        path: "/api/courses",
        method: "GET",
        courseId: null,
        sessionId: null,
        studentId: null,
        userId: null,
        userEmail: null,
        ipAddress: "203.0.113.10",
        ipCountry: null,
        userAgent: null,
        context: { attempt: 1 }
      }
    }

    function blockAudit(ipAddress: string): SpooledAuditLog {
      return {
        ...newEventIdentity(),
        eventType: "connection_access_block",
        actorId: null,
        actorEmail: "system",
        target: { ipAddress, matchedRule: null },
        reason: "此連線來源已被封鎖",
        ipAddress: null,
        userAgent: null
      }
    }

    it("writes every queued error event and block audit, and never duplicates on a replay", async () => {
      const events = Array.from({ length: 250 }, (_, index) => errorEvent(`spool ${index}`))
      const audits = [blockAudit("198.51.100.1"), blockAudit("198.51.100.2")]
      for (const row of events) enqueueSpooledEvent("error-event", row)
      for (const row of audits) enqueueSpooledEvent("block-audit", row)

      await flushEventSpool()

      const eventIds = events.map((row) => row.id)
      const auditIds = audits.map((row) => row.id)
      expect(await state.client.errorEvent.count({ where: { id: { in: eventIds } } })).toBe(250)
      expect(await state.client.auditLog.count({ where: { id: { in: auditIds } } })).toBe(2)
      expect(readdirSync(directory)).toEqual([])

      const stored = await state.client.errorEvent.findUnique({ where: { id: events[0].id } })
      expect(stored).toMatchObject({
        code: "AUTH_REQUIRED",
        severity: "info",
        httpStatus: 401,
        message: "spool 0",
        ipAddress: "203.0.113.10",
        // 實際發生時間保留在 context；createdAt 由資料庫在寫入當下決定。
        context: { attempt: 1, occurredAt: events[0].occurredAt }
      })
      const storedAudit = await state.client.auditLog.findUnique({ where: { id: audits[0].id } })
      expect(storedAudit).toMatchObject({
        eventType: "connection_access_block",
        actorEmail: "system",
        reason: "此連線來源已被封鎖",
        target: { ipAddress: "198.51.100.1", occurredAt: audits[0].occurredAt }
      })

      // 程序在寫入資料庫之後、刪除暫存檔之前中斷：同一批資料會再被處理一次。
      const replay = (rows: Array<SpooledErrorEvent | SpooledAuditLog>) =>
        `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`
      writeFileSync(
        join(directory, "error-event.1796700000000-4242-replayed-000001.ready.jsonl"),
        replay(events.slice(0, 50))
      )
      writeFileSync(
        join(directory, "block-audit.1796700000000-4242-replayed-000001.ready.jsonl"),
        replay(audits)
      )

      await flushEventSpool()

      expect(await state.client.errorEvent.count({ where: { id: { in: eventIds } } })).toBe(250)
      expect(await state.client.auditLog.count({ where: { id: { in: auditIds } } })).toBe(2)
      expect(readdirSync(directory)).toEqual([])
    })

    it("retries queued records after a readable PostgreSQL server becomes writable", async () => {
      const event = errorEvent("while PostgreSQL was read-only")
      const audit = blockAudit("198.51.100.4")
      enqueueSpooledEvent("error-event", event)
      enqueueSpooledEvent("block-audit", audit)

      const writableClient = state.client
      const readOnlyClient = new PrismaClient({
        adapter: new PrismaPg(
          {
            connectionString: databaseUrl,
            options: `-c search_path=${schema} -c default_transaction_read_only=on`
          },
          { schema }
        )
      })
      state.client = readOnlyClient
      try {
        expect(await readOnlyClient.$queryRaw`SELECT 1 AS ok`).toEqual([{ ok: 1 }])
        await flushEventSpool()

        expect(readdirSync(directory).sort()).toEqual([
          expect.stringMatching(/^block-audit\..+\.ready\.jsonl$/),
          expect.stringMatching(/^error-event\..+\.ready\.jsonl$/)
        ])
        expect(await readOnlyClient.auditLog.count({ where: { id: audit.id } })).toBe(0)
        expect(await readOnlyClient.errorEvent.count({ where: { id: event.id } })).toBe(0)
      } finally {
        state.client = writableClient
        await readOnlyClient.$disconnect()
      }

      // 模擬重啟，從磁碟接手剛才留下的待寫入檔案。
      resetEventSpoolForTests()
      await flushEventSpool()

      expect(await writableClient.errorEvent.count({ where: { id: event.id } })).toBe(1)
      expect(await writableClient.auditLog.count({ where: { id: audit.id } })).toBe(1)
      expect(readdirSync(directory)).toEqual([])
    })

    it("stores events with characters PostgreSQL rejects and sets aside rows it cannot store", async () => {
      const nul = String.fromCharCode(0)
      const withNul = {
        ...errorEvent("NUL"),
        sessionId: `session${nul}id`,
        message: `bad${nul}message`,
        context: { [`key${nul}`]: `value${nul}` }
      }
      // 無效的嚴重程度與不完整的資料列應另存，其他照常寫入。
      const invalid = {
        ...errorEvent("invalid"),
        severity: "bogus"
      } as unknown as SpooledErrorEvent
      const valid = errorEvent("valid")
      for (const row of [withNul, invalid, null, valid]) {
        enqueueSpooledEvent("error-event", row as SpooledErrorEvent)
      }
      const laterAudit = blockAudit("198.51.100.3")
      enqueueSpooledEvent("block-audit", laterAudit)

      await flushEventSpool()

      const replacement = String.fromCharCode(0xfffd)
      const stored = await state.client.errorEvent.findUnique({ where: { id: withNul.id } })
      expect(stored).toMatchObject({
        sessionId: `session${replacement}id`,
        message: `bad${replacement}message`,
        context: { [`key${replacement}`]: `value${replacement}` }
      })
      expect(await state.client.errorEvent.count({ where: { id: valid.id } })).toBe(1)
      expect(await state.client.errorEvent.count({ where: { id: invalid.id } })).toBe(0)
      expect(await state.client.auditLog.count({ where: { id: laterAudit.id } })).toBe(1)

      const files = readdirSync(directory)
      expect(files.filter((name) => name.endsWith(".ready.jsonl"))).toEqual([])
      const rejected = files.filter((name) => name.endsWith(".rejected.jsonl"))
      expect(rejected).toHaveLength(1)
      const saved = readFileSync(join(directory, rejected[0]), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
      expect(saved).toEqual([
        { row: invalid, error: expect.any(String) },
        { row: null, error: expect.any(String) }
      ])
    })
  })
})
