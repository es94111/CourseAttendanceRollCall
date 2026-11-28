import { prisma } from "@/lib/prisma"
import { safelyFinalizeSessionRagicSync } from "@/lib/ragic-sync"

export async function expireSessionIfNeeded(sessionId: string) {
  const session = await prisma.attendanceSession.findUnique({ where: { id: sessionId } })
  if (!session) return null
  if (session.status !== "active" || !session.autoExpireMinutes) return session
  const expiresAt = session.createdAt.getTime() + session.autoExpireMinutes * 60_000
  if (Date.now() <= expiresAt) return session
  // 逾時檢查可能落後於封存或重新開啟，只有仍使用原逾時設定的活動時段可以轉為逾時。
  const [expired] = await prisma.attendanceSession.updateManyAndReturn({
    where: { id: sessionId, status: "active", autoExpireMinutes: session.autoExpireMinutes },
    data: { status: "expired" }
  })
  if (!expired) return prisma.attendanceSession.findUnique({ where: { id: sessionId } })
  await safelyFinalizeSessionRagicSync(sessionId)
  return expired
}

export function attendanceStatus(
  attendedAt: Date,
  sessionOpenedAt: Date,
  lateThresholdMinutes: number
) {
  const lateAt = sessionOpenedAt.getTime() + lateThresholdMinutes * 60_000
  return attendedAt.getTime() <= lateAt ? "on_time" : "late"
}
