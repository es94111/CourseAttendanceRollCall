import { z } from "zod"
import { error, handleRouteError, json, parseJson, requireAdmin } from "@/lib/api"
import { withAuditTransaction } from "@/lib/audit"
import { prisma } from "@/lib/prisma"
import { safelyFinalizeSessionRagicSync } from "@/lib/ragic-sync"

export async function POST(request: Request, props: any) {
  const params = await props.params
  const guard = await requireAdmin()
  if ("response" in guard) return guard.response
  const parsed = await parseJson(
    request,
    z.object({ reason: z.string().trim().min(1).max(500, "原因過長") })
  )
  if ("response" in parsed) return parsed.response
  try {
    const session = await prisma.attendanceSession.findUnique({ where: { id: params.id } })
    if (!session) return error("點名 Session 不存在", 404)
    if (session.status === "active") return error("進行中的 Session 需先關閉後才能作廢", 400)
    // 作廢與稽核同一交易：稽核失敗時場次不會被作廢。
    await withAuditTransaction(async (tx, audit) => {
      await tx.attendanceSession.update({
        where: { id: params.id },
        data: { status: "voided", voidReason: parsed.data.reason }
      })
      await audit({
        eventType: "void_session",
        actorId: guard.user.id,
        actorEmail: guard.user.email ?? "",
        target: { sessionId: params.id, courseId: session.courseId },
        reason: parsed.data.reason
      })
    })
    await safelyFinalizeSessionRagicSync(params.id)
    return json({ message: "Session 已作廢" })
  } catch (cause) {
    return handleRouteError(cause)
  }
}
