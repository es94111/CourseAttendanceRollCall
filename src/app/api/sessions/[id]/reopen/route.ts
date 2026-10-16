import { error, handleRouteError, json, requireAdmin } from "@/lib/api"
import { withAuditTransaction } from "@/lib/audit"
import { prisma } from "@/lib/prisma"
import { safelyEnqueueExistingSessionRagicSync } from "@/lib/ragic-sync"

export async function POST(_request: Request, props: any) {
  const params = await props.params
  const guard = await requireAdmin()
  if ("response" in guard) return guard.response
  try {
    const session = await prisma.attendanceSession.findUnique({
      where: { id: params.id },
      include: { course: { select: { status: true } } }
    })
    if (!session) return error("點名 Session 不存在", 404)
    if (session.course.status === "archived")
      return error("此課程已封存，無法重新開啟 Session", 400)
    if (session.status === "active") return error("此 Session 已在進行中", 409)
    if (session.status === "voided") return error("已作廢的 Session 無法重新開啟", 400)
    const otherActive = await prisma.attendanceSession.findFirst({
      where: { courseId: session.courseId, status: "active", NOT: { id: session.id } }
    })
    if (otherActive) return error("此課程已有其他進行中的 Session", 409)

    const autoExpireExpired =
      session.autoExpireMinutes !== null &&
      session.createdAt.getTime() + session.autoExpireMinutes * 60_000 <= Date.now()

    // 重新開啟與稽核同一交易：稽核失敗時場次維持原本狀態。
    await withAuditTransaction(async (tx, audit) => {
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
        oldValue: { status: session.status, autoExpireMinutes: session.autoExpireMinutes },
        newValue: { status: reopened.status, autoExpireMinutes: reopened.autoExpireMinutes }
      })
      return reopened
    })
    await safelyEnqueueExistingSessionRagicSync(params.id)
    return json({ message: "點名已重新開啟" })
  } catch (cause) {
    return handleRouteError(cause)
  }
}
