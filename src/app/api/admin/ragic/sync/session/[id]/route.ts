import { recheckAdminRole } from "@/lib/admin-users"
import { error, handleRouteError, json, requireAdmin } from "@/lib/api"
import { prisma } from "@/lib/prisma"
import { isRagicEnabled } from "@/lib/ragic"
import {
  finalizeSessionRagicSync,
  isFinalizableSessionStatus,
  writeRagicManualResyncAudit
} from "@/lib/ragic-sync"

export async function POST(_request: Request, props: any) {
  const params = await props.params
  const guard = await requireAdmin("POST")
  if ("response" in guard) return guard.response
  if (!isRagicEnabled()) return error("Ragic 尚未啟用", 409)

  try {
    // 執行前重讀角色（E L3）：見 run 路由。
    if (!(await recheckAdminRole(guard.user.id))) return error("權限不足", 403)
    const session = await prisma.attendanceSession.findUnique({
      where: { id: params.id },
      select: { status: true }
    })
    if (!session) return error("找不到課次", 404)
    if (!isFinalizableSessionStatus(session.status)) {
      return error("課次仍在進行中，結束後才能同步完整課次資料", 409)
    }
    const queued = await finalizeSessionRagicSync(params.id)
    await writeRagicManualResyncAudit({
      actorId: guard.user.id,
      actorEmail: guard.user.email ?? "",
      target: { scope: "session", sessionId: params.id, queued: queued.queued }
    })
    return json({
      message: "Ragic 同步工作已加入佇列",
      summary: { queued: queued.queued, processed: 0, succeeded: 0, failed: 0 }
    })
  } catch (cause) {
    return handleRouteError(cause)
  }
}
