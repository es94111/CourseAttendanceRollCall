import { assertActorScope } from "@/lib/actor-scope"
import {
  ApiRouteError,
  error,
  handleRouteError,
  json,
  parseJson,
  requirePermission,
  requireStaff,
  sessionAccessError
} from "@/lib/api"
import { withAuditTransaction } from "@/lib/audit"
import { lockCourse } from "@/lib/course-lifecycle"
import { prisma } from "@/lib/prisma"
import { expireSessionIfNeeded } from "@/lib/session-expiry"
import { sessionSettingsPatchSchema } from "@/lib/validation"

export async function GET(_request: Request, props: any) {
  const params = await props.params
  const guard = await requireStaff("GET")
  if ("response" in guard) return guard.response
  try {
    await expireSessionIfNeeded(params.id)
    const session = await prisma.attendanceSession.findUnique({
      where: { id: params.id },
      include: { course: { include: { enrollments: true } }, records: true }
    })
    if (!session) return error("點名 Session 不存在", 404)
    const accessError = sessionAccessError(guard.user, session.courseId)
    if (accessError) return accessError
    return json({
      ...session,
      onTimeCount: session.records.filter((record) => record.status === "on_time").length,
      lateCount: session.records.filter((record) => record.status === "late").length,
      totalCount: session.records.length,
      enrolledCount: session.course.enrollments.length
    })
  } catch (cause) {
    return handleRouteError(cause)
  }
}

export async function PATCH(request: Request, props: any) {
  const params = await props.params
  const guard = await requirePermission("session_update", "PATCH")
  if ("response" in guard) return guard.response
  const parsed = await parseJson(request, sessionSettingsPatchSchema)
  if ("response" in parsed) return parsed.response
  try {
    const existing = await prisma.attendanceSession.findUnique({
      where: { id: params.id },
      select: { courseId: true }
    })
    if (!existing) return error("點名 Session 不存在", 404)
    const accessError = sessionAccessError(guard.user, existing.courseId)
    if (accessError) return accessError

    // 場次設定與稽核同一交易：稽核失敗時設定不會變更。
    const session = await withAuditTransaction(
      async (tx, audit) => {
        await assertActorScope(tx, guard.user, {
          permission: "session_update",
          courseId: existing.courseId,
          courseNotFoundMessage: "點名 Session 不存在"
        })
        const course = await lockCourse(tx, existing.courseId, "manage")
        if (!course) throw new ApiRouteError("點名 Session 不存在", 404)
        const current = await tx.attendanceSession.findUnique({
          where: { id: params.id },
          select: { qrCodeValiditySeconds: true }
        })
        if (!current) throw new ApiRouteError("點名 Session 不存在", 404)
        const [updated] = await tx.attendanceSession.updateManyAndReturn({
          where: { id: params.id, status: "active" },
          data: { qrCodeValiditySeconds: parsed.data.qrCodeValiditySeconds }
        })
        if (!updated) throw new ApiRouteError("只能修改進行中的 Session", 403)
        await audit({
          eventType: "session_settings_update",
          actorId: guard.user.id,
          actorEmail: guard.user.email ?? "",
          target: { sessionId: params.id, courseId: existing.courseId },
          oldValue: { qrCodeValiditySeconds: current.qrCodeValiditySeconds },
          newValue: { qrCodeValiditySeconds: updated.qrCodeValiditySeconds }
        })
        return updated
      },
      { isolationLevel: "ReadCommitted" }
    )
    return json(session)
  } catch (cause) {
    return handleRouteError(cause)
  }
}
