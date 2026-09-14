import { writeAuditLog } from "@/lib/audit"
import { logger } from "@/lib/logger"
import { prisma } from "@/lib/prisma"
import {
  getRagicConfig,
  isRagicEnabled,
  RagicApiError,
  type RagicConfig,
  safeRagicErrorMessage,
  upsertRagicAttendance
} from "@/lib/ragic"
import { attendanceStatusLabel } from "@/lib/status-label"
import { toTaipeiDate, toTaipeiDateTime } from "@/lib/time"
import type { AttendanceStatus, RagicSyncStatus, SessionStatus } from "@/types"

const ENTITY_TYPE = "attendance"
const SYSTEM_ACTOR_EMAIL = "system"
/**
 * 判定 syncing 工作已死的門檻。必須明顯大於 cron worker 的等待上限
 * （`scripts/ragic-sync-cron.mjs` 的 10 分鐘），否則逾時判斷會誤殺還在跑的批次：
 * 同一筆工作會被標記為 failed 並被下一個 tick 重新搶佔，導致 Ragic 重複列。
 */
const STALE_SYNCING_JOB_MS = 30 * 60_000
export const MAX_JOB_ATTEMPTS = 5

/**
 * Ragic 明確拒絕的錯誤（格式錯誤、權限不足、Sync Key 重複）再重試也不會成功，
 * 標記為永久失敗後不再自動重試，避免 worker 每次都重打同一批必敗的請求。
 */
export function isPermanentRagicFailure(cause: unknown) {
  return cause instanceof RagicApiError && !cause.retryable
}

export interface RagicAttendanceSnapshot {
  courseName: string
  courseId: string
  sessionId: string
  sessionStatus: SessionStatus
  studentId: string
  studentCode: string
  studentName: string
  sessionDate: string
  status: AttendanceStatus
  attendedAt: Date | null
  isManual: boolean
  externalKey: string
  lastSyncedAt: Date
}

export interface RagicSyncSummary {
  queued: number
  processed: number
  succeeded: number
  failed: number
}

export function ragicExternalKey(sessionId: string, studentId: string) {
  return `${sessionId}:${studentId}`
}

export function toRagicFieldValues(
  snapshot: RagicAttendanceSnapshot,
  config: RagicConfig = getRagicConfig()
) {
  const fields = config.fields
  const attendedAt =
    snapshot.status === "on_time" || snapshot.status === "late"
      ? toTaipeiDateTime(snapshot.attendedAt)
      : null
  const lastSyncedAt = toTaipeiDateTime(snapshot.lastSyncedAt)
  if (!snapshot.sessionDate || !lastSyncedAt) {
    throw new Error("Ragic 同步資料缺少日期或同步時間")
  }

  return {
    [fields.courseName]: snapshot.courseName,
    [fields.courseId]: snapshot.courseId,
    [fields.sessionId]: snapshot.sessionId,
    [fields.sessionStatus]: snapshot.sessionStatus,
    [fields.studentId]: snapshot.studentId,
    [fields.studentCode]: snapshot.studentCode,
    [fields.studentName]: snapshot.studentName,
    [fields.sessionDate]: snapshot.sessionDate,
    [fields.status]: attendanceStatusLabel(snapshot.status),
    [fields.attendedAt]: attendedAt ?? "",
    [fields.isManual]: snapshot.isManual ? "是" : "否",
    [fields.externalKey]: snapshot.externalKey,
    [fields.lastSyncedAt]: lastSyncedAt
  }
}

export async function enqueueRagicSync(sessionId: string, studentId: string) {
  if (!isRagicEnabled()) return null
  const externalKey = ragicExternalKey(sessionId, studentId)
  const attendanceRecord = await prisma.attendanceRecord.findUnique({
    where: { sessionId_studentId: { sessionId, studentId } },
    select: { id: true }
  })
  const job = await prisma.ragicSyncJob.upsert({
    where: { entityType_externalKey: { entityType: ENTITY_TYPE, externalKey } },
    create: {
      entityType: ENTITY_TYPE,
      externalKey,
      attendanceRecordId: attendanceRecord?.id ?? null,
      sessionId,
      studentId,
      status: "pending"
    },
    update: {
      attendanceRecordId: attendanceRecord?.id ?? null,
      status: "pending",
      attempts: 0,
      permanentFailure: false,
      lastError: null,
      lastAttemptAt: null,
      syncedAt: null
    }
  })

  return job
}

export async function safelyEnqueueRagicSync(sessionId: string, studentId: string) {
  if (!isRagicEnabled()) return null
  try {
    return await enqueueRagicSync(sessionId, studentId)
  } catch (cause) {
    // The source-of-truth attendance transaction has already succeeded. A
    // later administrator retry can recreate the job if the queue write fails.
    logger.error("ragic_sync_enqueue_error", {
      sessionId,
      studentId,
      error: safeRagicErrorMessage(cause)
    })
    return null
  }
}

/**
 * 以單一批次建立／重設某課次所有學生的同步工作，避免逐筆 findUnique + upsert
 * 造成 N+1 查詢。缺席學生沒有 attendanceRecord，仍必須建立工作，Ragic 端才能
 * 依「沒有紀錄 = 缺席」補上缺席列。
 */
export async function enqueueSessionRagicSyncBatch(sessionId: string, studentIds: string[]) {
  if (!isRagicEnabled() || studentIds.length === 0) return { queued: 0 }
  const records = await prisma.attendanceRecord.findMany({
    where: { sessionId, studentId: { in: studentIds } },
    select: { id: true, studentId: true }
  })
  const recordIds = new Map(records.map((record) => [record.studentId, record.id]))

  const data = studentIds.map((studentId) => ({
    entityType: ENTITY_TYPE,
    externalKey: ragicExternalKey(sessionId, studentId),
    attendanceRecordId: recordIds.get(studentId) ?? null,
    sessionId,
    studentId,
    status: "pending" as RagicSyncStatus
  }))
  await prisma.ragicSyncJob.createMany({ data, skipDuplicates: true })
  await prisma.ragicSyncJob.updateMany({
    where: { entityType: ENTITY_TYPE, sessionId, studentId: { in: studentIds } },
    data: {
      status: "pending",
      attempts: 0,
      permanentFailure: false,
      lastError: null,
      lastAttemptAt: null,
      syncedAt: null
    }
  })

  return { queued: data.length }
}

export async function finalizeSessionRagicSync(sessionId: string) {
  if (!isRagicEnabled()) return { queued: 0 }
  const session = await prisma.attendanceSession.findUnique({
    where: { id: sessionId },
    include: { course: { include: { enrollments: { select: { studentId: true } } } } }
  })
  if (!session || !isFinalizableSessionStatus(session.status)) return { queued: 0 }

  return enqueueSessionRagicSyncBatch(
    sessionId,
    session.course.enrollments.map((enrollment) => enrollment.studentId)
  )
}

export function isFinalizableSessionStatus(status: string) {
  return status === "closed" || status === "expired" || status === "voided"
}

export async function safelyFinalizeSessionRagicSync(sessionId: string) {
  if (!isRagicEnabled()) return { queued: 0 }
  try {
    return await finalizeSessionRagicSync(sessionId)
  } catch (cause) {
    logger.error("ragic_session_sync_enqueue_error", {
      sessionId,
      error: safeRagicErrorMessage(cause)
    })
    return { queued: 0 }
  }
}

export async function enqueueExistingSessionRagicSync(sessionId: string) {
  if (!isRagicEnabled()) return { queued: 0 }
  const jobs = await prisma.ragicSyncJob.findMany({
    where: { sessionId },
    select: { studentId: true }
  })
  return enqueueSessionRagicSyncBatch(
    sessionId,
    jobs.map((job) => job.studentId)
  )
}

export async function safelyEnqueueExistingSessionRagicSync(sessionId: string) {
  if (!isRagicEnabled()) return { queued: 0 }
  try {
    return await enqueueExistingSessionRagicSync(sessionId)
  } catch (cause) {
    logger.error("ragic_existing_session_sync_enqueue_error", {
      sessionId,
      error: safeRagicErrorMessage(cause)
    })
    return { queued: 0 }
  }
}

/**
 * 學生個資（姓名）被匿名化後，既有的 Ragic 列仍留有舊姓名。這裡只重設該生
 * 既有的同步工作，不會為沒有同步紀錄的課次新造 Ragic 列。
 */
export async function safelyResyncStudentRagicSync(studentId: string) {
  if (!isRagicEnabled()) return { queued: 0 }
  try {
    const reset = await prisma.ragicSyncJob.updateMany({
      where: { entityType: ENTITY_TYPE, studentId },
      data: {
        status: "pending",
        attempts: 0,
        permanentFailure: false,
        lastError: null,
        lastAttemptAt: null,
        syncedAt: null
      }
    })
    return { queued: reset.count }
  } catch (cause) {
    logger.error("ragic_student_resync_enqueue_error", {
      studentId,
      error: safeRagicErrorMessage(cause)
    })
    return { queued: 0 }
  }
}

export async function processRagicSyncJob(jobId: string) {
  if (!isRagicEnabled()) return null

  const job = await prisma.ragicSyncJob.findUnique({
    where: { id: jobId },
    include: { session: { select: { courseId: true } } }
  })
  if (!job) return null

  const claimed = await prisma.ragicSyncJob.updateMany({
    where: { id: jobId, status: { in: ["pending", "failed"] } },
    data: {
      status: "syncing",
      attempts: { increment: 1 },
      lastAttemptAt: new Date(),
      lastError: null
    }
  })
  if (claimed.count !== 1) return null

  const target = {
    courseId: job.session.courseId,
    sessionId: job.sessionId,
    studentId: job.studentId,
    externalKey: job.externalKey,
    ragicRecordId: job.ragicRecordId
  }

  try {
    const snapshot = await loadRagicAttendanceSnapshot(
      job.sessionId,
      job.studentId,
      job.externalKey
    )
    const config = getRagicConfig()
    const result = await upsertRagicAttendance(
      snapshot.externalKey,
      toRagicFieldValues(snapshot, config)
    )
    const syncedAt = new Date()
    const markedSuccess = await prisma.ragicSyncJob.updateMany({
      where: { id: jobId, status: "syncing" },
      data: {
        attendanceRecordId: await findAttendanceRecordId(job.sessionId, job.studentId),
        status: "success",
        ragicRecordId: result.recordId,
        lastError: null,
        syncedAt,
        lastAttemptAt: syncedAt
      }
    })
    if (markedSuccess.count !== 1) return null
    await safelyWriteAudit("ragic_sync", {
      ...target,
      ragicRecordId: result.recordId,
      status: "success"
    })
    return { status: "success" as const, recordId: result.recordId }
  } catch (cause) {
    const errorMessage = safeRagicErrorMessage(cause).slice(0, 1_000)
    const permanentFailure = isPermanentRagicFailure(cause)
    const markedFailure = await prisma.ragicSyncJob.updateMany({
      where: { id: jobId, status: "syncing" },
      data: {
        status: "failed",
        permanentFailure,
        lastError: errorMessage,
        lastAttemptAt: new Date()
      }
    })
    if (markedFailure.count !== 1) return null
    await safelyWriteAudit("ragic_sync_failed", {
      ...target,
      status: "failed",
      error: errorMessage
    })
    return { status: "failed" as const, error: errorMessage, permanentFailure }
  }
}

export async function processRagicSyncJobs(
  filter: { sessionId?: string; courseId?: string } = {},
  options: { statuses?: RagicSyncStatus[]; limit?: number; includeExhausted?: boolean } = {}
) {
  if (!isRagicEnabled()) {
    return { queued: 0, processed: 0, succeeded: 0, failed: 0 } satisfies RagicSyncSummary
  }
  await prisma.ragicSyncJob.updateMany({
    where: {
      status: "syncing",
      lastAttemptAt: { lt: new Date(Date.now() - STALE_SYNCING_JOB_MS) }
    },
    data: { status: "failed", lastError: "同步工作逾時，已標記為可重試" }
  })
  const limit = options.limit ? Math.min(Math.max(Math.trunc(options.limit), 1), 100) : undefined
  const jobs = await prisma.ragicSyncJob.findMany({
    where: {
      status: { in: options.statuses ?? ["pending", "failed"] },
      ...(options.includeExhausted
        ? {}
        : { permanentFailure: false, attempts: { lt: MAX_JOB_ATTEMPTS } }),
      ...(filter.sessionId ? { sessionId: filter.sessionId } : {}),
      ...(filter.courseId ? { session: { courseId: filter.courseId } } : {})
    },
    orderBy: { createdAt: "asc" },
    ...(limit ? { take: limit } : {})
  })
  const summary: RagicSyncSummary = {
    queued: jobs.length,
    processed: 0,
    succeeded: 0,
    failed: 0
  }
  for (const job of jobs) {
    const result = await processRagicSyncJob(job.id)
    if (!result) continue
    summary.processed += 1
    if (result.status === "success") summary.succeeded += 1
    else summary.failed += 1
  }
  return summary
}

export async function loadRagicAttendanceSnapshot(
  sessionId: string,
  studentId: string,
  externalKey = ragicExternalKey(sessionId, studentId)
): Promise<RagicAttendanceSnapshot> {
  const [session, student, attendanceRecord] = await Promise.all([
    prisma.attendanceSession.findUnique({
      where: { id: sessionId },
      include: { course: true }
    }),
    prisma.student.findUnique({ where: { id: studentId } }),
    prisma.attendanceRecord.findUnique({
      where: { sessionId_studentId: { sessionId, studentId } }
    })
  ])
  if (!session || !student) throw new Error("找不到 Ragic 同步所需的課次或學生資料")
  const status = attendanceRecord?.status ?? "absent"
  const sessionDate = toTaipeiDate(session.officialStartTime)
  if (!sessionDate) throw new Error("課次缺少有效日期")
  return {
    courseName: session.course.name,
    courseId: session.courseId,
    sessionId,
    sessionStatus: session.status,
    studentId,
    studentCode: student.studentCode ?? "",
    studentName: student.name,
    sessionDate,
    status,
    attendedAt: attendanceRecord?.attendedAt ?? null,
    isManual: attendanceRecord?.isManual ?? false,
    externalKey,
    lastSyncedAt: new Date()
  }
}

async function findAttendanceRecordId(sessionId: string, studentId: string) {
  const record = await prisma.attendanceRecord.findUnique({
    where: { sessionId_studentId: { sessionId, studentId } },
    select: { id: true }
  })
  return record?.id ?? null
}

async function safelyWriteAudit(eventType: "ragic_sync" | "ragic_sync_failed", target: unknown) {
  try {
    await writeAuditLog({
      eventType,
      actorEmail: SYSTEM_ACTOR_EMAIL,
      target
    })
  } catch (cause) {
    logger.error("ragic_audit_error", { error: safeRagicErrorMessage(cause) })
  }
}

export async function writeRagicManualResyncAudit(input: {
  actorId: string
  actorEmail: string
  target: unknown
}) {
  try {
    return await writeAuditLog({
      eventType: "ragic_manual_resync",
      actorId: input.actorId,
      actorEmail: input.actorEmail,
      target: input.target
    })
  } catch (cause) {
    logger.error("ragic_manual_resync_audit_error", { error: safeRagicErrorMessage(cause) })
    return null
  }
}

export function ragicSyncStatusLabel(status: RagicSyncStatus) {
  const labels: Record<RagicSyncStatus, string> = {
    pending: "待同步",
    syncing: "同步中",
    success: "已成功",
    failed: "失敗"
  }
  return labels[status]
}
