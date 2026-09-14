import { writeAuditLog } from "@/lib/audit"
import { logger } from "@/lib/logger"
import { prisma } from "@/lib/prisma"
import {
  getRagicConfig,
  isRagicEnabled,
  type RagicConfig,
  safeRagicErrorMessage,
  upsertRagicAttendance
} from "@/lib/ragic"
import { attendanceStatusLabel } from "@/lib/status-label"
import { toTaipeiDate, toTaipeiDateTime } from "@/lib/time"
import type { AttendanceStatus, RagicSyncStatus, SessionStatus } from "@/types"

const ENTITY_TYPE = "attendance"
const SYSTEM_ACTOR_EMAIL = "system"
const STALE_SYNCING_JOB_MS = 10 * 60_000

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

export async function finalizeSessionRagicSync(sessionId: string) {
  if (!isRagicEnabled()) return { queued: 0 }
  const session = await prisma.attendanceSession.findUnique({
    where: { id: sessionId },
    include: { course: { include: { enrollments: { select: { studentId: true } } } } }
  })
  if (!session || !isFinalizableSessionStatus(session.status)) return { queued: 0 }

  let queued = 0
  for (const enrollment of session.course.enrollments) {
    await enqueueRagicSync(sessionId, enrollment.studentId)
    queued += 1
  }
  return { queued }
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
  let queued = 0
  for (const job of jobs) {
    await enqueueRagicSync(sessionId, job.studentId)
    queued += 1
  }
  return { queued }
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
    const markedFailure = await prisma.ragicSyncJob.updateMany({
      where: { id: jobId, status: "syncing" },
      data: { status: "failed", lastError: errorMessage, lastAttemptAt: new Date() }
    })
    if (markedFailure.count !== 1) return null
    await safelyWriteAudit("ragic_sync_failed", {
      ...target,
      status: "failed",
      error: errorMessage
    })
    return { status: "failed" as const, error: errorMessage }
  }
}

export async function processRagicSyncJobs(
  filter: { sessionId?: string; courseId?: string } = {},
  options: { statuses?: RagicSyncStatus[]; limit?: number } = {}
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
