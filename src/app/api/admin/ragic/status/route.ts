import { handleRouteError, json, requireAdmin } from "@/lib/api"
import { prisma } from "@/lib/prisma"
import {
  getRagicCapacity,
  getRagicConfig,
  isRagicEnabled,
  isRagicWorkerConfigured,
  safeRagicErrorMessage
} from "@/lib/ragic"
import { toTaipeiDateTime } from "@/lib/time"

export async function GET(_request: Request) {
  const guard = await requireAdmin()
  if ("response" in guard) return guard.response
  try {
    const url = new URL(_request.url)
    const sessionId = url.searchParams.get("sessionId") || undefined
    const courseId = url.searchParams.get("courseId") || undefined
    const where = {
      ...(sessionId ? { sessionId } : {}),
      ...(courseId ? { session: { courseId } } : {})
    }
    const [jobs, latestJob] = await Promise.all([
      prisma.ragicSyncJob.findMany({ where, select: { status: true } }),
      prisma.ragicSyncJob.findFirst({
        where: { ...where, status: "success" },
        orderBy: { syncedAt: "desc" },
        select: { syncedAt: true }
      })
    ])
    const counts = { pending: 0, syncing: 0, success: 0, failed: 0 }
    for (const job of jobs) counts[job.status] += 1

    let ragicConfigured = false
    if (isRagicEnabled()) {
      try {
        getRagicConfig()
        ragicConfigured = true
      } catch {
        ragicConfigured = false
      }
    }

    let capacity = null
    let capacityError: string | null = null
    if (isRagicEnabled() && ragicConfigured) {
      try {
        capacity = await getRagicCapacity()
      } catch (cause) {
        capacityError = safeRagicErrorMessage(cause)
      }
    }

    const reachable = isRagicEnabled() && ragicConfigured && capacityError === null
    const workerConfigured = isRagicEnabled() && isRagicWorkerConfigured()
    const configured = ragicConfigured && workerConfigured

    return json({
      enabled: isRagicEnabled(),
      configured,
      reachable,
      workerConfigured,
      counts,
      lastSuccessfulSync: toTaipeiDateTime(latestJob?.syncedAt),
      capacity,
      capacityError
    })
  } catch (cause) {
    return handleRouteError(cause)
  }
}
