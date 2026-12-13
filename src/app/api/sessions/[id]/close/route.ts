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
import { lockCourse } from "@/lib/course-lifecycle"
import { prisma } from "@/lib/prisma"
import { safelyFinalizeSessionRagicSync } from "@/lib/ragic-sync"
import { getClientIpMetadata } from "@/lib/request-ip"

export async function POST(request: Request, props: any) {
  const params = await props.params
  const guard = await requirePermission("session_close", "POST")
  if ("response" in guard) return guard.response
  try {
    const existing = await prisma.attendanceSession.findUnique({
      where: { id: params.id },
      select: { courseId: true }
    })
    if (!existing) return error("點名 Session 不存在", 404)
    const accessError = sessionAccessError(guard.user, existing.courseId)
    if (accessError) return accessError
    // 關閉與稽核同一交易：稽核失敗時關閉會回滾。
    await withAuditTransaction(
      async (tx, audit) => {
        await assertActorScope(tx, guard.user, {
          permission: "session_close",
          courseId: existing.courseId,
          courseNotFoundMessage: "點名 Session 不存在"
        })
        const course = await lockCourse(tx, existing.courseId, "manage")
        if (!course) throw new ApiRouteError("點名 Session 不存在", 404)
        const session = await tx.attendanceSession.findUnique({
          where: { id: params.id },
          select: { status: true }
        })
        if (!session) throw new ApiRouteError("點名 Session 不存在", 404)
        if (session.status === "voided")
          throw new ApiRouteError("已作廢的 Session 無法變更狀態", 400)
        await tx.attendanceSession.update({ where: { id: params.id }, data: { status: "closed" } })
        await audit({
          eventType: "session_closed",
          actorId: guard.user.id,
          actorEmail: guard.user.email ?? "",
          target: { sessionId: params.id, courseId: existing.courseId },
          oldValue: { status: session.status },
          newValue: { status: "closed" },
          ipAddress: getClientIpMetadata(request.headers).ipAddress,
          userAgent: request.headers.get("user-agent")
        })
      },
      { isolationLevel: "ReadCommitted" }
    )
    await safelyFinalizeSessionRagicSync(params.id)
    return json({ message: "點名已關閉" })
  } catch (cause) {
    return handleRouteError(cause)
  }
}
