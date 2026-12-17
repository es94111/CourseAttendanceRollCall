import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  recordErrorEvent: vi.fn(async (_event: Record<string, unknown>) => undefined),
  prisma: {
    user: { findUnique: vi.fn() },
    student: { findMany: vi.fn() }
  }
}))

vi.mock("@/lib/auth", () => ({ auth: mocks.auth }))
vi.mock("@/lib/connection-access", () => ({
  checkConnectionAccess: vi.fn(async () => ({
    allowed: true,
    reason: null,
    rule: null,
    identity: { ipAddress: null, ipCountry: null, userAgent: null }
  }))
}))
vi.mock("@/lib/error-events", () => ({ recordErrorEvent: mocks.recordErrorEvent }))
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }))
vi.mock("@/lib/audit", () => ({ withAuditTransaction: vi.fn() }))
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }))
vi.mock("@/lib/request-security", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/request-security")>()),
  hasTrustedRequestOrigin: () => true
}))
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ origin: "http://localhost:3000" }))
}))

import {
  resetStudentSearchLimit,
  GET as searchStudents
} from "@/app/api/courses/[id]/students/search/route"
import { GET as listStudents } from "@/app/api/students/route"
import {
  escapeLikePattern,
  findStudentIdsOutsideCourseScope,
  visibleStudentWhere
} from "@/lib/student-scope"

// 名冊可見範圍：受課程限制的工作人員平時只看得到自己可管理課程的學生；要加入其他
// 課程的既有學生時，才透過課程底下的搜尋以姓名或學號查詢，而且只拿得到姓名與學號。

function signIn(options: {
  role?: string
  restrictedTo?: string[] | null
  overrides?: Array<{ key: string; allowed: boolean }>
}) {
  mocks.auth.mockResolvedValue({
    user: { id: "user-1", email: "staff@example.test", name: "助教", role: options.role ?? "user" }
  })
  mocks.prisma.user.findUnique.mockResolvedValue({
    courseAccessRestricted: options.restrictedTo != null,
    permissionOverrides: options.overrides ?? [],
    courseAccess: (options.restrictedTo ?? []).map((courseId) => ({ courseId }))
  })
}

function search(courseId: string, query: string | null) {
  const url = new URL(`http://localhost:3000/api/courses/${courseId}/students/search`)
  if (query !== null) url.searchParams.set("q", query)
  return searchStudents(new Request(url), { params: Promise.resolve({ id: courseId }) })
}

beforeEach(() => {
  vi.resetAllMocks()
  resetStudentSearchLimit()
  mocks.prisma.student.findMany.mockResolvedValue([])
})

describe("visibleStudentWhere", () => {
  it("adds no condition for unrestricted staff", () => {
    expect(visibleStudentWhere(null)).toEqual({})
  })

  it("limits restricted staff to students enrolled in their courses", () => {
    expect(visibleStudentWhere(["course-1", "course-2"])).toEqual({
      enrollments: { some: { courseId: { in: ["course-1", "course-2"] } } }
    })
  })

  it("shows nothing to a restricted user whose course list is empty", () => {
    expect(visibleStudentWhere([])).toEqual({
      enrollments: { some: { courseId: { in: [] } } }
    })
  })
})

describe("findStudentIdsOutsideCourseScope", () => {
  it("skips the lookup for unrestricted staff", async () => {
    const db = { student: { findMany: vi.fn() } }
    const result = await findStudentIdsOutsideCourseScope(db as never, null, {})
    expect(result.size).toBe(0)
    expect(db.student.findMany).not.toHaveBeenCalled()
  })

  it("looks for enrollments, attendance and leave records outside the list", async () => {
    const db = { student: { findMany: vi.fn(async () => [{ id: "student-2" }]) } }
    const within = { enrollments: { some: { courseId: "course-1" } } }
    const result = await findStudentIdsOutsideCourseScope(db as never, ["course-1"], within)

    expect([...result]).toEqual(["student-2"])
    const outside = { courseId: { notIn: ["course-1"] } }
    expect(db.student.findMany).toHaveBeenCalledWith({
      where: {
        AND: [
          within,
          {
            OR: [
              { enrollments: { some: outside } },
              { records: { some: { session: outside } } },
              { leaveRecords: { some: { session: outside } } }
            ]
          }
        ]
      },
      select: { id: true }
    })
  })
})

describe("escapeLikePattern", () => {
  it("leaves ordinary text unchanged", () => {
    expect(escapeLikePattern("王小明 A001")).toBe("王小明 A001")
  })

  it("escapes the characters LIKE treats as wildcards", () => {
    expect(escapeLikePattern("100%")).toBe(String.raw`100\%`)
    expect(escapeLikePattern("A_1")).toBe(String.raw`A\_1`)
    expect(escapeLikePattern(String.raw`a\b`)).toBe(String.raw`a\\b`)
    expect(escapeLikePattern("%_")).toBe(String.raw`\%\_`)
  })
})

describe("GET /api/students", () => {
  it("returns only students in the caller's courses for restricted staff", async () => {
    signIn({ restrictedTo: ["course-1"] })
    const response = await listStudents()
    expect(response.status).toBe(200)
    expect(mocks.prisma.student.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { enrollments: { some: { courseId: { in: ["course-1"] } } } }
      })
    )
  })

  it("returns every student for unrestricted staff", async () => {
    signIn({ restrictedTo: null })
    await listStudents()
    expect(mocks.prisma.student.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: {} })
    )
  })
})

describe("GET /api/courses/[id]/students/search", () => {
  it("returns only id, name and student code, and excludes students already in the course", async () => {
    signIn({ restrictedTo: ["course-1"] })
    mocks.prisma.student.findMany.mockResolvedValue([
      { id: "student-9", studentCode: "B009", name: "林小美" }
    ])

    const response = await search("course-1", " 林小 ")
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      results: [{ id: "student-9", studentCode: "B009", name: "林小美" }],
      hasMore: false
    })
    expect(mocks.prisma.student.findMany).toHaveBeenCalledWith({
      where: {
        enrollments: { none: { courseId: "course-1" } },
        OR: [
          { name: { contains: "林小", mode: "insensitive" } },
          { studentCode: { contains: "林小", mode: "insensitive" } }
        ]
      },
      // Email 與帳號綁定狀態不在查詢欄位內，搜尋結果不可能帶出來。
      select: { id: true, studentCode: true, name: true },
      orderBy: [{ studentCode: "asc" }, { name: "asc" }, { id: "asc" }],
      take: 21
    })
  })

  it("caps the result at 20 rows and says when there are more", async () => {
    signIn({ restrictedTo: ["course-1"] })
    mocks.prisma.student.findMany.mockResolvedValue(
      Array.from({ length: 21 }, (_, index) => ({
        id: `student-${index}`,
        studentCode: `A${String(index).padStart(3, "0")}`,
        name: `學生${index}`
      }))
    )

    const body = await (await search("course-1", "學生")).json()
    expect(body.results).toHaveLength(20)
    expect(body.hasMore).toBe(true)
  })

  it("escapes LIKE wildcards at the route layer: % and _ match literally", async () => {
    signIn({ restrictedTo: ["course-1"] })
    mocks.prisma.student.findMany.mockResolvedValue([])

    const response = await search("course-1", "%")
    expect(response.status).toBe(200)
    // equals + insensitive 在 PostgreSQL 翻成 ILIKE，% 仍是萬用字元，
    // 單字完整比對也要跳脫，否則 "%" 會列舉全部未選課學生。
    expect(mocks.prisma.student.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [
            { name: { equals: String.raw`\%`, mode: "insensitive" } },
            { studentCode: { equals: String.raw`\%`, mode: "insensitive" } }
          ]
        })
      })
    )

    mocks.prisma.student.findMany.mockClear()
    await search("course-1", "100%")
    expect(mocks.prisma.student.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [
            { name: { contains: String.raw`100\%`, mode: "insensitive" } },
            { studentCode: { contains: String.raw`100\%`, mode: "insensitive" } }
          ]
        })
      })
    )
  })

  it("treats % and _ in the query as literal characters", async () => {
    signIn({ restrictedTo: ["course-1"] })
    await search("course-1", "%_")
    const where = mocks.prisma.student.findMany.mock.calls[0][0].where
    expect(where.OR[0].name.contains).toBe(String.raw`\%\_`)
  })

  it("uses exact matching for a one-character name outside the BMP", async () => {
    signIn({ restrictedTo: ["course-1"] })
    const response = await search("course-1", "𠮷")
    expect(response.status).toBe(200)
    const where = mocks.prisma.student.findMany.mock.calls[0][0].where
    expect(where.OR).toEqual([
      { name: { equals: "𠮷", mode: "insensitive" } },
      { studentCode: { equals: "𠮷", mode: "insensitive" } }
    ])
  })

  it.each([
    ["a missing query", null],
    ["an empty query", "   "],
    ["an overlong query", "a".repeat(65)]
  ])("rejects %s without querying the database", async (_label, query) => {
    signIn({ restrictedTo: ["course-1"] })
    const response = await search("course-1", query)
    expect(response.status).toBe(400)
    expect(mocks.prisma.student.findMany).not.toHaveBeenCalled()
  })

  it("answers 404 for a course outside the caller's list, same as a missing course", async () => {
    signIn({ restrictedTo: ["course-1"] })
    const response = await search("course-9", "王小")
    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({ error: "課程不存在" })
    expect(mocks.prisma.student.findMany).not.toHaveBeenCalled()
  })

  it("requires the student_create permission", async () => {
    signIn({
      restrictedTo: ["course-1"],
      overrides: [{ key: "student_create", allowed: false }]
    })
    const response = await search("course-1", "王小")
    expect(response.status).toBe(403)
    expect(mocks.prisma.student.findMany).not.toHaveBeenCalled()
  })

  it("rejects students", async () => {
    signIn({ role: "student" })
    const response = await search("course-1", "王小")
    expect(response.status).toBe(403)
    expect(mocks.prisma.student.findMany).not.toHaveBeenCalled()
  })

  it("limits how many searches one account can run per minute", async () => {
    signIn({ restrictedTo: ["course-1"] })
    const statuses: number[] = []
    for (let i = 0; i < 61; i++) statuses.push((await search("course-1", `王${i}`)).status)

    expect(statuses.slice(0, 60).every((status) => status === 200)).toBe(true)
    expect(statuses[60]).toBe(429)
    expect(mocks.prisma.student.findMany).toHaveBeenCalledTimes(60)
    expect(mocks.recordErrorEvent).toHaveBeenCalledWith(
      expect.objectContaining({ code: "RATE_LIMITED", userId: "user-1", courseId: "course-1" })
    )
  })
})
