import { assertActorScope } from "@/lib/actor-scope"
import {
  ApiRouteError,
  error,
  handleRouteError,
  json,
  requirePermission,
  sessionAccessError
} from "@/lib/api"
import { withAuditTransaction } from "@/lib/audit"
import { lockAttendanceSession, lockCourse } from "@/lib/course-lifecycle"
import { prisma } from "@/lib/prisma"
import { safelyEnqueueExistingSessionRagicSync } from "@/lib/ragic-sync"

export async function POST(_request: Request, props: any) {
  const params = await props.params
  const guard = await requirePermission("session_open", "POST")
  if ("response" in guard) return guard.response
  try {
    const existing = await prisma.attendanceSession.findUnique({
      where: { id: params.id },
      select: { courseId: true }
    })
    if (!existing) return error("點名 Session 不存在", 404)
    const accessError = sessionAccessError(guard.user, existing.courseId)
    if (accessError) return accessError

    // 重新開啟與稽核同一交易：稽核失敗時場次維持原本狀態。
    await withAuditTransaction(
      async (tx, audit) => {
        await assertActorScope(tx, guard.user, {
          permission: "session_open",
          courseId: existing.courseId,
          courseNotFoundMessage: "點名 Session 不存在"
        })
        const course = await lockCourse(tx, existing.courseId, "manage")
        if (!course) throw new ApiRouteError("點名 Session 不存在", 404)
        if (course.status === "archived") {
          throw new ApiRouteError("此課程已封存，無法重新開啟 Session", 400)
        }
        // 先鎖場次列再讀狀態（E-B1）：見 close 路由註解。鎖順序固定為
        // 課程→場次，與 checkin／void 一致。鎖定回傳的狀態即為閘門
        // 依據；其後 findUnique 只取重開需要的其他欄位（autoExpire、
        // createdAt、courseId），狀態不再以它為準。
        const locked = await lockAttendanceSession(tx, params.id)
        if (!locked) throw new ApiRouteError("點名 Session 不存在", 404)
        if (locked.status === "active") throw new ApiRouteError("此 Session 已在進行中", 409)
        if (locked.status === "voided")
          throw new ApiRouteError("已作廢的 Session 無法重新開啟", 400)
        const session = await tx.attendanceSession.findUnique({ where: { id: params.id } })
        if (!session) throw new ApiRouteError("點名 Session 不存在", 404)
        const otherActive = await tx.attendanceSession.findFirst({
          where: { courseId: session.courseId, status: "active", NOT: { id: session.id } },
          select: { id: true }
        })
        if (otherActive) throw new ApiRouteError("此課程已有其他進行中的 Session", 409)

        const autoExpireExpired =
          session.autoExpireMinutes !== null &&
          session.createdAt.getTime() + session.autoExpireMinutes * 60_000 <= Date.now()
        await tx.rollCallHandoff.deleteMany({ where: { courseId: existing.courseId } })
        const reopened = await tx.attendanceSession.update({
          where: { id: params.id },
          data: {
            status: "active",
            ...(autoExpireExpired ? { autoExpireMinutes: null } : {})
          }
        })
        await audit({
          eventType: "session_reopened",
          actorId: guard.user.id,
          actorEmail: guard.user.email ?? "",
          target: { sessionId: params.id, courseId: session.courseId },
          oldValue: { status: locked.status, autoExpireMinutes: session.autoExpireMinutes },
          newValue: { status: reopened.status, autoExpireMinutes: reopened.autoExpireMinutes }
        })
        return reopened
      },
      { isolationLevel: "ReadCommitted" }
    )
    await safelyEnqueueExistingSessionRagicSync(params.id)
    return json({ message: "點名已重新開啟" })
  } catch (cause) {
    return handleRouteError(cause)
  }
}
