import { prisma } from "@/lib/prisma"
import { toTaipeiIso } from "@/lib/time"

type ErrorEventLike = {
  id: string
  code: unknown
  severity: unknown
  httpStatus: number
  message: string
  path: string | null
  method: string | null
  courseId: string | null
  sessionId: string | null
  studentId: string | null
  userId: string | null
  userEmail: string | null
  ipAddress: string | null
  ipCountry: string | null
  userAgent: string | null
  context: unknown
  createdAt: Date
}

export interface ErrorLogRow {
  id: string
  code: string
  severity: string
  httpStatus: number
  message: string
  path: string | null
  method: string | null
  courseName: string | null
  sessionLabel: string | null
  sessionLabelEn: string | null
  studentDisplay: string | null
  studentDisplayEn: string | null
  studentId: string | null
  userEmail: string | null
  ipAddress: string | null
  ipCountry: string | null
  userAgent: string | null
  context: unknown
  createdAt: string
}

/**
 * 將 ErrorEvent 原始列補上課程名稱、點名場次次序、學生姓名／學號等易讀資訊，
 * 作法與 serializeAuditLogs 一致：先收集所有外部 ID，批次查詢後在記憶體中組裝，
 * 避免逐列查詢資料庫（N+1）。courseId/sessionId/studentId 皆非外鍵，關聯資料
 * 即使已被刪除（例如學生個資已依規刪除）也不會影響這裡的查詢。
 */
export async function serializeErrorLogs(logs: ErrorEventLike[]): Promise<ErrorLogRow[]> {
  const sessionIds = new Set<string>()
  const studentIds = new Set<string>()
  const directCourseIds = new Set<string>()

  for (const log of logs) {
    if (log.sessionId) sessionIds.add(log.sessionId)
    if (log.studentId) studentIds.add(log.studentId)
    if (log.courseId) directCourseIds.add(log.courseId)
  }

  const sessions = sessionIds.size
    ? await prisma.attendanceSession.findMany({
        where: { id: { in: [...sessionIds] } },
        select: { id: true, courseId: true, createdAt: true }
      })
    : []

  const courseIds = new Set(directCourseIds)
  for (const session of sessions) courseIds.add(session.courseId)

  const [courses, students, courseSessions] = await Promise.all([
    courseIds.size
      ? prisma.course.findMany({
          where: { id: { in: [...courseIds] } },
          select: { id: true, name: true }
        })
      : Promise.resolve([]),
    studentIds.size
      ? prisma.student.findMany({
          where: { id: { in: [...studentIds] } },
          select: { id: true, name: true, studentCode: true }
        })
      : Promise.resolve([]),
    courseIds.size
      ? prisma.attendanceSession.findMany({
          where: { courseId: { in: [...courseIds] } },
          select: { id: true, courseId: true },
          orderBy: [{ courseId: "asc" }, { createdAt: "asc" }]
        })
      : Promise.resolve([])
  ])

  const courseById = new Map(courses.map((course) => [course.id, course]))
  const studentById = new Map(students.map((student) => [student.id, student]))
  const sessionById = new Map(sessions.map((session) => [session.id, session]))
  const sessionOrderById = new Map<string, number>()
  const sessionCountByCourse = new Map<string, number>()
  for (const session of courseSessions) {
    const count = (sessionCountByCourse.get(session.courseId) ?? 0) + 1
    sessionCountByCourse.set(session.courseId, count)
    sessionOrderById.set(session.id, count)
  }

  return logs.map((log) => {
    const session = log.sessionId ? sessionById.get(log.sessionId) : null
    const courseId = log.courseId ?? session?.courseId ?? null
    const course = courseId ? courseById.get(courseId) : null
    const student = log.studentId ? studentById.get(log.studentId) : null
    const sessionOrder = log.sessionId ? sessionOrderById.get(log.sessionId) : null

    return {
      id: log.id,
      code: String(log.code),
      severity: String(log.severity),
      httpStatus: log.httpStatus,
      message: log.message,
      path: log.path,
      method: log.method,
      courseName: course?.name ?? null,
      sessionLabel: sessionOrder ? `第 ${sessionOrder} 次點名` : null,
      sessionLabelEn: sessionOrder ? `Roll call #${sessionOrder}` : null,
      studentDisplay: student
        ? student.studentCode
          ? `${student.name}（學號 ${student.studentCode}）`
          : student.name
        : null,
      studentDisplayEn: student
        ? student.studentCode
          ? `${student.name} (student ID ${student.studentCode})`
          : student.name
        : null,
      studentId: log.studentId,
      userEmail: log.userEmail,
      ipAddress: log.ipAddress,
      ipCountry: log.ipCountry,
      userAgent: log.userAgent,
      context: log.context,
      createdAt: toTaipeiIso(log.createdAt) ?? ""
    }
  })
}
