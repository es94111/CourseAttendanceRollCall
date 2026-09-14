import { error, handleRouteError, json, parseJson, requireAdmin } from "@/lib/api"
import { prisma } from "@/lib/prisma"
import { isRagicEnabled } from "@/lib/ragic"
import {
  finalizeSessionRagicSync,
  processRagicSyncJobs,
  writeRagicManualResyncAudit
} from "@/lib/ragic-sync"
import { endOfTaipeiDay, startOfTaipeiDay } from "@/lib/time"
import { ragicSyncSchema } from "@/lib/validation"

export async function POST(request: Request) {
  const guard = await requireAdmin()
  if ("response" in guard) return guard.response
  const parsed = await parseJson(request, ragicSyncSchema)
  if ("response" in parsed) return parsed.response
  if (!isRagicEnabled()) return error("Ragic 尚未啟用", 409)

  try {
    const { scope, sessionId, courseId, startDate, endDate } = parsed.data
    let summary = { queued: 0, processed: 0, succeeded: 0, failed: 0 }

    if (scope === "session") {
      if (!sessionId) return error("請提供 Session ID", 400)
      const queued = await finalizeSessionRagicSync(sessionId, { dispatch: false })
      const result = await processRagicSyncJobs({ sessionId })
      summary = { ...result, queued: queued.queued }
    } else if (scope === "course") {
      if (!courseId) return error("請提供 Course ID", 400)
      const sessions = await prisma.attendanceSession.findMany({
        where: { courseId, status: { not: "voided" } },
        select: { id: true }
      })
      for (const session of sessions) {
        const queued = await finalizeSessionRagicSync(session.id, { dispatch: false })
        summary.queued += queued.queued
      }
      const result = await processRagicSyncJobs({ courseId })
      summary = { ...result, queued: summary.queued }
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
          status: { not: "voided" }
        },
        select: { id: true }
      })
      for (const session of sessions) {
        const queued = await finalizeSessionRagicSync(session.id, { dispatch: false })
        summary.queued += queued.queued
        const result = await processRagicSyncJobs({ sessionId: session.id })
        summary = addProcessedSummary(summary, result)
      }
    } else {
      summary = await processRagicSyncJobs({ sessionId, courseId }, { statuses: ["failed"] })
    }

    await writeRagicManualResyncAudit({
      actorId: guard.user.id,
      actorEmail: guard.user.email ?? "",
      target: { scope, sessionId, courseId, startDate, endDate, ...summary }
    })
    return json({ message: "Ragic 同步作業完成", summary })
  } catch (cause) {
    return handleRouteError(cause)
  }
}

function addProcessedSummary(left: typeof summaryShape, right: typeof summaryShape) {
  return {
    queued: left.queued,
    processed: left.processed + right.processed,
    succeeded: left.succeeded + right.succeeded,
    failed: left.failed + right.failed
  }
}

const summaryShape = {
  queued: 0,
  processed: 0,
  succeeded: 0,
  failed: 0
}
