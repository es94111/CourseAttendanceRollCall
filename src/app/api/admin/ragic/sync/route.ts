import { recheckAdminRole } from "@/lib/admin-users"
import { error, handleRouteError, json, parseJson, requireAdmin } from "@/lib/api"
import { prisma } from "@/lib/prisma"
import { isRagicEnabled } from "@/lib/ragic"
import {
  finalizeSessionRagicSync,
  isFinalizableSessionStatus,
  writeRagicManualResyncAudit
} from "@/lib/ragic-sync"
import { endOfTaipeiDay, startOfTaipeiDay } from "@/lib/time"
import { ragicSyncSchema } from "@/lib/validation"

export async function POST(request: Request) {
  const guard = await requireAdmin("POST")
  if ("response" in guard) return guard.response
  const parsed = await parseJson(request, ragicSyncSchema)
  if ("response" in parsed) return parsed.response
  if (!isRagicEnabled()) return error("Ragic 尚未啟用", 409)

  try {
    // 執行前重讀角色（E L3）：見 run 路由。
    if (!(await recheckAdminRole(guard.user.id))) return error("權限不足", 403)
    const { scope, sessionId, courseId, startDate, endDate } = parsed.data
    const summary = { queued: 0, processed: 0, succeeded: 0, failed: 0 }

    if (scope === "session") {
      if (!sessionId) return error("請提供 Session ID", 400)
      const session = await prisma.attendanceSession.findUnique({
        where: { id: sessionId },
        select: { status: true }
      })
      if (!session) return error("找不到課次", 404)
      if (!isFinalizableSessionStatus(session.status)) {
        return error("課次仍在進行中，結束後才能同步完整課次資料", 409)
      }
      const queued = await finalizeSessionRagicSync(sessionId)
      summary.queued = queued.queued
    } else if (scope === "course") {
      if (!courseId) return error("請提供 Course ID", 400)
      const sessions = await prisma.attendanceSession.findMany({
        where: { courseId, status: { in: ["closed", "expired", "voided"] } },
        select: { id: true }
      })
      for (const session of sessions) {
        const queued = await finalizeSessionRagicSync(session.id)
        summary.queued += queued.queued
      }
    } else if (scope === "range") {
      if (!startDate || !endDate) return error("請提供開始日期與結束日期", 400)
      const rangeStart = startOfTaipeiDay(startDate)
      const rangeEnd = endOfTaipeiDay(endDate)
      if (!rangeStart || !rangeEnd) return error("日期格式錯誤", 400)
      const sessions = await prisma.attendanceSession.findMany({
        where: {
          officialStartTime: {
            gte: rangeStart,
            lte: rangeEnd
          },
          status: { in: ["closed", "expired", "voided"] }
        },
        select: { id: true }
      })
      for (const session of sessions) {
        const queued = await finalizeSessionRagicSync(session.id)
        summary.queued += queued.queued
      }
    } else {
      const requeued = await prisma.ragicSyncJob.updateMany({
        where: {
          status: "failed",
          ...(sessionId ? { sessionId } : {}),
          ...(courseId ? { session: { courseId } } : {})
        },
        // 管理員手動重試要解除永久失敗標記與次數上限，否則工作會立刻被
        // processRagicSyncJobs 的篩選條件排除。
        data: {
          status: "pending",
          attempts: 0,
          permanentFailure: false,
          lastError: null
        }
      })
      summary.queued = requeued.count
    }

    await writeRagicManualResyncAudit({
      actorId: guard.user.id,
      actorEmail: guard.user.email ?? "",
      target: { scope, sessionId, courseId, startDate, endDate, ...summary }
    })
    return json({ message: "Ragic 同步工作已加入佇列", summary })
  } catch (cause) {
    return handleRouteError(cause)
  }
}
