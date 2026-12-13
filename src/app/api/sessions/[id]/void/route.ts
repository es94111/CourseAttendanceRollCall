import { z } from "zod"
import { assertActorScope } from "@/lib/actor-scope"
import {
  ApiRouteError,
  error,
  handleRouteError,
  json,
  parseJson,
  requirePermission,
  sessionAccessError
} from "@/lib/api"
import { withAuditTransaction } from "@/lib/audit"
import { lockAttendanceSession, lockCourse } from "@/lib/course-lifecycle"
import { prisma } from "@/lib/prisma"
import { safelyFinalizeSessionRagicSync } from "@/lib/ragic-sync"

export async function POST(request: Request, props: any) {
  const params = await props.params
  const guard = await requirePermission("session_delete", "POST")
  if ("response" in guard) return guard.response
  const parsed = await parseJson(
    request,
    z.object({ reason: z.string().trim().min(1).max(500, "原因過長") })
  )
  if ("response" in parsed) return parsed.response
  try {
    const existing = await prisma.attendanceSession.findUnique({
      where: { id: params.id },
      select: { courseId: true }
    })
    if (!existing) return error("點名 Session 不存在", 404)
    const accessError = sessionAccessError(guard.user, existing.courseId)
    if (accessError) return accessError
    // 作廢與稽核同一交易：稽核失敗時場次不會被作廢。
    await withAuditTransaction(
      async (tx, audit) => {
        await assertActorScope(tx, guard.user, {
          permission: "session_delete",
          courseId: existing.courseId,
          courseNotFoundMessage: "點名 Session 不存在"
        })
        const course = await lockCourse(tx, existing.courseId, "manage")
        if (!course) throw new ApiRouteError("點名 Session 不存在", 404)
        // 先鎖場次列再讀狀態（E-B1）：見 close 路由註解。鎖順序固定為
        // 課程→場次，與 checkin／reopen 一致。
        const locked = await lockAttendanceSession(tx, params.id)
        if (!locked) throw new ApiRouteError("點名 Session 不存在", 404)
        if (locked.status === "active")
          throw new ApiRouteError("進行中的 Session 需先關閉後才能作廢", 400)
        await tx.attendanceSession.update({
          where: { id: params.id },
          data: { status: "voided", voidReason: parsed.data.reason }
        })
        await audit({
          eventType: "void_session",
          actorId: guard.user.id,
          actorEmail: guard.user.email ?? "",
          target: { sessionId: params.id, courseId: existing.courseId },
          reason: parsed.data.reason
        })
      },
      { isolationLevel: "ReadCommitted" }
    )
    await safelyFinalizeSessionRagicSync(params.id)
    return json({ message: "Session 已作廢" })
  } catch (cause) {
    return handleRouteError(cause)
  }
}
