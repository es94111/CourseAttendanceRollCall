import { assertActorScope } from "@/lib/actor-scope"
import {
  ApiRouteError,
  courseAccessError,
  error,
  handleRouteError,
  json,
  parseJson,
  requirePermission,
  requireStaff
} from "@/lib/api"
import { withAuditTransaction } from "@/lib/audit"
import { lockCourse } from "@/lib/course-lifecycle"
import { prisma } from "@/lib/prisma"
import { safelyFinalizeSessionRagicSync } from "@/lib/ragic-sync"
import { getClientIpMetadata } from "@/lib/request-ip"
import { serializeCourse } from "@/lib/serializers"
import { coursePatchSchema } from "@/lib/validation"

function courseAuditSnapshot(course: {
  name: string
  dayOfWeek: number
  startTime: string
  endTime: string
  lateThresholdMinutes: number
  status: string
}) {
  return {
    name: course.name,
    dayOfWeek: course.dayOfWeek,
    startTime: course.startTime,
    endTime: course.endTime,
    lateThresholdMinutes: course.lateThresholdMinutes,
    status: course.status
  }
}

export async function GET(_request: Request, props: any) {
  const params = await props.params
  const guard = await requireStaff("GET")
  if ("response" in guard) return guard.response
  const accessError = courseAccessError(guard.user, params.id)
  if (accessError) return accessError
  try {
    const course = await prisma.course.findUnique({
      where: { id: params.id },
      include: {
        _count: { select: { enrollments: true } },
        enrollments: { include: { student: true }, orderBy: { createdAt: "asc" } },
        sessions: { orderBy: { createdAt: "desc" }, include: { records: true } }
      }
    })
    if (!course) return error("課程不存在", 404)
    return json({
      ...serializeCourse(course),
      students: course.enrollments.map(({ student }) => ({
        id: student.id,
        studentCode: student.studentCode,
        name: student.name,
        googleEmail: student.googleEmail,
        isGoogleLinked: Boolean(student.userId)
      })),
      sessions: course.sessions
    })
  } catch (cause) {
    return handleRouteError(cause)
  }
}

export async function PUT(request: Request, props: any) {
  const params = await props.params
  const guard = await requirePermission("course_update", "PUT")
  if ("response" in guard) return guard.response
  const accessError = courseAccessError(guard.user, params.id)
  if (accessError) return accessError
  const parsed = await parseJson(request, coursePatchSchema)
  if ("response" in parsed) return parsed.response
  const data = parsed.data as any
  try {
    // 更新與稽核同一交易：前像（existing）在交易內讀取，避免並行更新時稽核的
    // oldValue 記錄到另一筆交易的舊值；稽核失敗時更新會回滾。
    const { course, lateThresholdChanged } = await withAuditTransaction(async (tx, audit) => {
      await assertActorScope(tx, guard.user, {
        permission: "course_update",
        courseId: params.id
      })
      const existing = await tx.course.findUnique({ where: { id: params.id } })
      if (!existing) throw new ApiRouteError("課程不存在", 404)
      if ((data.startTime ?? existing.startTime) >= (data.endTime ?? existing.endTime))
        throw new ApiRouteError("結束時間必須晚於開始時間", 400)
      const updated = await tx.course.update({ where: { id: params.id }, data })
      await audit({
        eventType: "course_update",
        actorId: guard.user.id,
        actorEmail: guard.user.email ?? "",
        target: { courseId: updated.id, courseName: updated.name },
        oldValue: courseAuditSnapshot(existing),
        newValue: courseAuditSnapshot(updated),
        ipAddress: getClientIpMetadata(request.headers).ipAddress,
        userAgent: request.headers.get("user-agent")
      })
      return {
        course: updated,
        lateThresholdChanged:
          data.lateThresholdMinutes !== undefined &&
          data.lateThresholdMinutes !== existing.lateThresholdMinutes
      }
    })
    return json({ ...serializeCourse(course), lateThresholdChanged })
  } catch (cause) {
    return handleRouteError(cause)
  }
}

export async function DELETE(request: Request, props: any) {
  const params = await props.params
  const guard = await requirePermission("course_delete", "DELETE")
  if ("response" in guard) return guard.response
  const accessError = courseAccessError(guard.user, params.id)
  if (accessError) return accessError
  try {
    const permanent = new URL(request.url).searchParams.get("permanent") === "true"
    const ipAddress = getClientIpMetadata(request.headers).ipAddress
    const userAgent = request.headers.get("user-agent")
    // 封存／刪除與稽核同一交易：稽核失敗時異動會回滾，不會出現無紀錄的刪除。
    const closedSessions = await withAuditTransaction(
      async (tx, audit) => {
        await assertActorScope(tx, guard.user, {
          permission: "course_delete",
          courseId: params.id
        })
        const course = await lockCourse(tx, params.id, "manage")
        if (!course) throw new ApiRouteError("課程不存在", 404)
        if (!permanent) {
          if (course.status === "archived") return []
          await tx.course.update({ where: { id: params.id }, data: { status: "archived" } })
          await tx.rollCallHandoff.deleteMany({ where: { courseId: params.id } })
          const closed = await tx.attendanceSession.updateManyAndReturn({
            where: { courseId: params.id, status: "active" },
            data: { status: "closed" },
            select: { id: true }
          })
          await audit({
            eventType: "course_archive",
            actorId: guard.user.id,
            actorEmail: guard.user.email ?? "",
            target: {
              courseId: course.id,
              courseName: course.name,
              closedSessionIds: closed.map((session) => session.id)
            },
            oldValue: courseAuditSnapshot(course),
            newValue: { ...courseAuditSnapshot(course), status: "archived" },
            ipAddress,
            userAgent
          })
          return closed
        }

        if (course.status !== "archived") {
          throw new ApiRouteError("只能永久刪除已封存的課程", 409)
        }
        const sessions = await tx.attendanceSession.findMany({
          where: { courseId: params.id },
          select: { id: true }
        })
        const sessionIds = sessions.map((session) => session.id)

        if (sessionIds.length > 0) {
          await tx.attendanceRecord.deleteMany({ where: { sessionId: { in: sessionIds } } })
          await tx.leaveRecord.deleteMany({ where: { sessionId: { in: sessionIds } } })
          await tx.attendanceSession.deleteMany({ where: { id: { in: sessionIds } } })
        }
        await tx.courseEnrollment.deleteMany({ where: { courseId: params.id } })
        await tx.course.delete({ where: { id: params.id } })
        await audit({
          eventType: "course_delete",
          actorId: guard.user.id,
          actorEmail: guard.user.email ?? "",
          target: {
            courseId: course.id,
            courseName: course.name,
            sessionCount: sessionIds.length
          },
          oldValue: courseAuditSnapshot(course),
          ipAddress,
          userAgent
        })
        return []
      },
      { isolationLevel: "ReadCommitted" }
    )
    await Promise.all(closedSessions.map(({ id }) => safelyFinalizeSessionRagicSync(id)))
    return json({ message: permanent ? "課程已刪除" : "課程已封存" })
  } catch (cause) {
    return handleRouteError(cause)
  }
}
