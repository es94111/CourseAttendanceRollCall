import type { AttendanceSession } from "@prisma/client"
import { writeAuditLogBestEffort } from "@/lib/audit"
import { prisma } from "@/lib/prisma"
import { safelyFinalizeSessionRagicSync } from "@/lib/ragic-sync"

export function isPastSessionDeadline(
  session: Pick<AttendanceSession, "createdAt" | "autoExpireMinutes">,
  now = Date.now()
) {
  const { autoExpireMinutes, createdAt } = session
  return Boolean(autoExpireMinutes && now > createdAt.getTime() + autoExpireMinutes * 60_000)
}

// 無人留在投影頁時，進入工作區或下次開場也會處理逾時。只檢查操作者有權存取的課程。
export async function expireOverdueSessions(courseIds: string[] | null) {
  const active = await prisma.attendanceSession.findMany({
    where: {
      status: "active",
      autoExpireMinutes: { not: null },
      ...(courseIds ? { courseId: { in: courseIds } } : {})
    },
    select: { id: true, createdAt: true, autoExpireMinutes: true }
  })
  for (const session of active) {
    if (isPastSessionDeadline(session)) await expireSessionIfNeeded(session.id)
  }
}

export async function expireSessionIfNeeded(sessionId: string) {
  const session = await prisma.attendanceSession.findUnique({ where: { id: sessionId } })
  if (!session) return null
  if (session.status !== "active" || !isPastSessionDeadline(session)) return session
  // 逾時檢查可能落後於封存或重新開啟，只有仍使用原逾時設定的活動時段可以轉為逾時。
  const [expired] = await prisma.attendanceSession.updateManyAndReturn({
    where: { id: sessionId, status: "active", autoExpireMinutes: session.autoExpireMinutes },
    data: { status: "expired" }
  })
  if (!expired) return prisma.attendanceSession.findUnique({ where: { id: sessionId } })
  await safelyFinalizeSessionRagicSync(sessionId)
  // 逾時轉換已生效，稽核採 best-effort：寫入失敗會另外留下 audit_write_lost 告警。
  await writeAuditLogBestEffort({
    eventType: "session_expired",
    actorId: null,
    actorEmail: "system:session-expiry",
    target: { sessionId, courseId: expired.courseId }
  })
  return expired
}

export { attendanceStatus } from "@/lib/attendance-status"
