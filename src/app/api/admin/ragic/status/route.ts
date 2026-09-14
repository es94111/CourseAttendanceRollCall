import { handleRouteError, json, requireAdmin } from "@/lib/api"
import { prisma } from "@/lib/prisma"
import {
  getRagicCapacity,
  getRagicConfig,
  isRagicEnabled,
  safeRagicErrorMessage
} from "@/lib/ragic"

export async function GET(request: Request) {
  const guard = await requireAdmin()
  if ("response" in guard) return guard.response
  try {
    const url = new URL(request.url)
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

    let capacity = null
    let capacityError: string | null = null
    if (isRagicEnabled()) {
      try {
        capacity = await getRagicCapacity()
      } catch (cause) {
        capacityError = safeRagicErrorMessage(cause)
      }
    }

    let configured = false
    if (isRagicEnabled()) {
      try {
        getRagicConfig()
        configured = true
      } catch {
        configured = false
      }
    }

    return json({
      enabled: isRagicEnabled(),
      configured,
      counts,
      lastSuccessfulSync: latestJob?.syncedAt?.toISOString() ?? null,
      capacity,
      capacityError
    })
  } catch (cause) {
    return handleRouteError(cause)
  }
}
