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
        // 先鎖場次列再讀狀態（E-B1）：課程鎖是 FOR NO KEY UPDATE，
        // 關閉／重開／作廢三方彼此不衝突；只憑課程鎖時，並行作廢可在
        // 重開的重查與寫入之間提交，把已作廢場次復活。FOR UPDATE 讓
        // 後取得鎖者讀到已提交的最新狀態，狀態檢查與寫入序列化。
        // 鎖順序固定為課程→場次，與 checkin／void 一致，不引進死鎖。
        const locked = await lockAttendanceSession(tx, params.id)
        if (!locked) throw new ApiRouteError("點名 Session 不存在", 404)
        if (locked.status === "voided")
          throw new ApiRouteError("已作廢的 Session 無法變更狀態", 400)
        await tx.attendanceSession.update({ where: { id: params.id }, data: { status: "closed" } })
        await audit({
          eventType: "session_closed",
          actorId: guard.user.id,
          actorEmail: guard.user.email ?? "",
          target: { sessionId: params.id, courseId: existing.courseId },
          oldValue: { status: locked.status },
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
