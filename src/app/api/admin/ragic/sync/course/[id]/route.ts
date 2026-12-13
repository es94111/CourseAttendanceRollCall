import { recheckAdminRole } from "@/lib/admin-users"
import { error, handleRouteError, json, requireAdmin } from "@/lib/api"
import { prisma } from "@/lib/prisma"
import { isRagicEnabled } from "@/lib/ragic"
import { finalizeSessionRagicSync, writeRagicManualResyncAudit } from "@/lib/ragic-sync"

export async function POST(_request: Request, props: any) {
  const params = await props.params
  const guard = await requireAdmin("POST")
  if ("response" in guard) return guard.response
  if (!isRagicEnabled()) return error("Ragic 尚未啟用", 409)

  try {
    // 執行前重讀角色（E L3）：見 run 路由。
    if (!(await recheckAdminRole(guard.user.id))) return error("權限不足", 403)
    const course = await prisma.course.findUnique({
      where: { id: params.id },
      select: { id: true }
    })
    if (!course) return error("找不到課程", 404)
    const sessions = await prisma.attendanceSession.findMany({
      where: { courseId: params.id, status: { in: ["closed", "expired", "voided"] } },
      select: { id: true }
    })
    let queued = 0
    for (const session of sessions) {
      const result = await finalizeSessionRagicSync(session.id)
      queued += result.queued
    }
    await writeRagicManualResyncAudit({
      actorId: guard.user.id,
      actorEmail: guard.user.email ?? "",
      target: { scope: "course", courseId: params.id, queued }
    })
    return json({
      message: "Ragic 同步工作已加入佇列",
      summary: { queued, processed: 0, succeeded: 0, failed: 0 }
    })
  } catch (cause) {
    return handleRouteError(cause)
  }
}
