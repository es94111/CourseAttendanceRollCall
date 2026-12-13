import { beforeEach, describe, expect, it, vi } from "vitest"

const prismaMock = vi.hoisted(() => ({
  attendanceSession: {
    findMany: vi.fn()
  },
  courseEnrollment: {
    findMany: vi.fn()
  },
  errorEvent: {
    create: vi.fn(async () => ({}))
  }
}))

const writeAuditLogMock = vi.hoisted(() => vi.fn(async () => ({})))

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))
vi.mock("@/lib/auth", () => ({
  auth: vi.fn(async () => ({
    user: { id: "admin-1", email: "teacher@school.edu", role: "admin" }
  }))
}))
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ origin: "http://localhost:3000" }))
}))
vi.mock("@/lib/connection-access", () => ({
  checkConnectionAccess: vi.fn(async () => ({ allowed: true, reason: null, rule: null }))
}))
vi.mock("@/lib/audit", () => ({ writeAuditLog: writeAuditLogMock }))

import { GET } from "@/app/api/courses/[id]/export/route"

const COURSE_ID = "course-1"
const SESSION_ID = "session-1"

const student1 = { id: "student-1", studentCode: "A001", name: "準時學生" }
const student2 = { id: "student-2", studentCode: "A002", name: "遲到學生" }
const student3 = { id: "student-3", studentCode: "A003", name: "缺席學生" }
const removedStudent = { id: "student-9", studentCode: "A009", name: "已退選學生" }
const sessionDate = new Date("2026-09-01T01:00:00.000Z")

const session = {
  id: SESSION_ID,
  courseId: COURSE_ID,
  createdAt: sessionDate,
  records: [
    {
      id: "record-1",
      sessionId: SESSION_ID,
      studentId: student1.id,
      status: "on_time",
      attendedAt: new Date("2026-09-01T01:05:00.000Z"),
      ipAddress: "192.0.2.1",
      ipCountry: "TW",
      ipCountryName: "Taiwan",
      userAgent: "Vitest",
      student: student1
    },
    {
      id: "record-2",
      sessionId: SESSION_ID,
      studentId: student2.id,
      status: "late",
      attendedAt: new Date("2026-09-01T01:30:00.000Z"),
      ipAddress: null,
      ipCountry: null,
      ipCountryName: null,
      userAgent: null,
      student: student2
    },
    {
      id: "record-9",
      sessionId: SESSION_ID,
      studentId: removedStudent.id,
      status: "on_time",
      attendedAt: new Date("2026-09-01T01:10:00.000Z"),
      ipAddress: null,
      ipCountry: null,
      ipCountryName: null,
      userAgent: null,
      student: removedStudent
    }
  ]
}

const session2 = {
  id: "session-2",
  courseId: COURSE_ID,
  createdAt: new Date("2026-09-02T01:00:00.000Z"),
  records: [
    {
      id: "record-3",
      sessionId: "session-2",
      studentId: student3.id,
      status: "leave",
      attendedAt: null,
      ipAddress: null,
      ipCountry: null,
      ipCountryName: null,
      userAgent: null,
      student: student3
    }
  ]
}

function routeProps() {
  return { params: Promise.resolve({ id: COURSE_ID }) }
}

async function callGet(request: Request) {
  const response = await GET(request, routeProps())
  expect(response).toBeDefined()
  return response as Response
}

beforeEach(() => {
  vi.clearAllMocks()
  prismaMock.attendanceSession.findMany.mockResolvedValue([session])
  prismaMock.courseEnrollment.findMany.mockResolvedValue([
    { student: student1 },
    { student: student2 },
    { student: student3 }
  ])
})

describe("GET /api/courses/[id]/export", () => {
  it("exports a student-by-date matrix when no status filter is set", async () => {
    const response = await callGet(
      new Request(`http://localhost:3000/api/courses/${COURSE_ID}/export?confirmed=true`)
    )

    expect(response.status).toBe(200)
    const csv = await response.text()
    const lines = csv.trimEnd().split("\n")

    // 矩陣格式：標題列＋每位學生一列（含已退選但有歷史紀錄者）。
    expect(lines).toHaveLength(5)
    expect(lines[0]).toBe("學生姓名,學號,2026-09-01")
    expect(lines[1]).toBe("準時學生,A001,on_time 09:05")
    expect(lines[2]).toBe("遲到學生,A002,late 09:30")
    expect(lines[3]).toBe("缺席學生,A003,absent")
    expect(lines[4]).toBe("已退選學生,A009,on_time 09:10")
    // IP／裝置資訊欄位已隨矩陣格式移除。
    expect(csv).not.toContain("192.0.2.1")
    expect(csv).not.toContain("Vitest")
    expect(writeAuditLogMock).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "export_attendance",
        target: expect.objectContaining({ total: 4 })
      })
    )
  })

  it("exports multiple sessions as date columns and leave as status only", async () => {
    prismaMock.attendanceSession.findMany.mockResolvedValue([session, session2])

    const response = await callGet(
      new Request(`http://localhost:3000/api/courses/${COURSE_ID}/export?confirmed=true`)
    )

    expect(response.status).toBe(200)
    const csv = await response.text()
    const lines = csv.trimEnd().split("\n")

    expect(lines[0]).toBe("學生姓名,學號,2026-09-01,2026-09-02")
    expect(lines[1]).toBe("準時學生,A001,on_time 09:05,absent")
    expect(lines[3]).toBe("缺席學生,A003,absent,leave")
    expect(writeAuditLogMock).toHaveBeenCalledWith(
      expect.objectContaining({
        target: expect.objectContaining({ total: 8 })
      })
    )
  })

  it("disambiguates two sessions on the same day with start times", async () => {
    prismaMock.attendanceSession.findMany.mockResolvedValue([
      session,
      { ...session2, id: "session-3", createdAt: new Date("2026-09-01T05:00:00.000Z") }
    ])

    const response = await callGet(
      new Request(`http://localhost:3000/api/courses/${COURSE_ID}/export?confirmed=true`)
    )

    expect(response.status).toBe(200)
    const lines = (await response.text()).trimEnd().split("\n")
    // 2026-09-01T01:00:00Z＝台北 09:00；05:00Z＝台北 13:00。
    expect(lines[0]).toBe("學生姓名,學號,2026-09-01 09:00,2026-09-01 13:00")
    expect(new Set(lines[0].split(",")).size).toBe(lines[0].split(",").length)
  })

  it("rejects exports over 30,000 cells", async () => {
    const students = Array.from({ length: 301 }, (_, i) => ({
      student: { id: `student-${i}`, studentCode: `A${i}`, name: `學生${i}` }
    }))
    const sessions = Array.from({ length: 100 }, (_, i) => ({
      id: `session-${i}`,
      courseId: COURSE_ID,
      createdAt: new Date("2026-09-01T01:00:00.000Z"),
      records: []
    }))
    prismaMock.attendanceSession.findMany.mockResolvedValue(sessions)
    prismaMock.courseEnrollment.findMany.mockResolvedValue(students)

    const response = await callGet(
      new Request(`http://localhost:3000/api/courses/${COURSE_ID}/export?confirmed=true`)
    )

    expect(response.status).toBe(400)
    expect(await response.text()).toContain("匯出格數超過 30,000")
  })

  it("requires the PII export confirmation", async () => {
    const response = await callGet(
      new Request(`http://localhost:3000/api/courses/${COURSE_ID}/export`)
    )

    expect(response.status).toBe(400)
    expect(prismaMock.attendanceSession.findMany).not.toHaveBeenCalled()
    expect(prismaMock.courseEnrollment.findMany).not.toHaveBeenCalled()
  })
})
