import { handleRouteError, json, requireAdmin } from "@/lib/api"
import { prisma } from "@/lib/prisma"
import {
  getRagicCapacity,
  getRagicConfig,
  isRagicEnabled,
  isRagicWorkerConfigured,
  safeRagicErrorMessage
} from "@/lib/ragic"
import { MAX_JOB_ATTEMPTS } from "@/lib/ragic-sync"
import { toTaipeiDateTime } from "@/lib/time"

const FAILURE_LIST_LIMIT = 20

export async function GET(_request: Request) {
  const guard = await requireAdmin("GET")
  if ("response" in guard) return guard.response
  try {
    const url = new URL(_request.url)
    const sessionId = url.searchParams.get("sessionId") || undefined
    const courseId = url.searchParams.get("courseId") || undefined
    const where = {
      ...(sessionId ? { sessionId } : {}),
      ...(courseId ? { session: { courseId } } : {})
    }
    const [grouped, latestJob, failures] = await Promise.all([
      prisma.ragicSyncJob.groupBy({
        by: ["status"],
        where,
        _count: { _all: true }
      }),
      prisma.ragicSyncJob.findFirst({
        where: { ...where, status: "success" },
        orderBy: { syncedAt: "desc" },
        select: { syncedAt: true }
      }),
      prisma.ragicSyncJob.findMany({
        where: { ...where, status: "failed" },
        orderBy: { lastAttemptAt: "desc" },
        take: FAILURE_LIST_LIMIT,
        select: {
          id: true,
          sessionId: true,
          studentId: true,
          externalKey: true,
          attempts: true,
          permanentFailure: true,
          lastError: true,
          lastAttemptAt: true,
          student: { select: { studentCode: true, name: true } },
          session: {
            select: { officialStartTime: true, course: { select: { name: true } } }
          }
        }
      })
    ])
    const counts = { pending: 0, syncing: 0, success: 0, failed: 0 }
    for (const group of grouped) counts[group.status] = group._count._all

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
        capacity = await getRagicCapacity({ force: url.searchParams.get("refresh") === "true" })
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
      maxAttempts: MAX_JOB_ATTEMPTS,
      failures: failures.map((job) => ({
        id: job.id,
        sessionId: job.sessionId,
        studentId: job.studentId,
        externalKey: job.externalKey,
        attempts: job.attempts,
        permanentFailure: job.permanentFailure,
        retryState: job.permanentFailure
          ? "permanent"
          : job.attempts >= MAX_JOB_ATTEMPTS
            ? "exhausted"
            : "retryable",
        lastError: job.lastError,
        lastAttemptAt: toTaipeiDateTime(job.lastAttemptAt),
        studentCode: job.student?.studentCode ?? null,
        studentName: job.student?.name ?? null,
        courseName: job.session?.course?.name ?? null,
        sessionTime: toTaipeiDateTime(job.session?.officialStartTime)
      })),
      lastSuccessfulSync: toTaipeiDateTime(latestJob?.syncedAt),
      capacity,
      capacityError
    })
  } catch (cause) {
    return handleRouteError(cause)
  }
}
