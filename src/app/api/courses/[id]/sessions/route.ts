import { error, handleRouteError, json, parseJson, requireAdmin } from "@/lib/api"
import { withAuditTransaction } from "@/lib/audit"
import { prisma } from "@/lib/prisma"
import { toTaipeiIso } from "@/lib/time"
import { sessionCreateSchema } from "@/lib/validation"

export async function GET(_request: Request, props: any) {
  const params = await props.params
  const guard = await requireAdmin()
  if ("response" in guard) return guard.response
  try {
    const sessions = await prisma.attendanceSession.findMany({
      where: { courseId: params.id },
      orderBy: { createdAt: "desc" }
    })
    return json(
      sessions.map((session) => ({
        ...session,
        officialStartTime: toTaipeiIso(session.officialStartTime),
        createdAt: toTaipeiIso(session.createdAt)
      }))
    )
  } catch (cause) {
    return handleRouteError(cause)
  }
}

export async function POST(request: Request, props: any) {
  const params = await props.params
  const guard = await requireAdmin()
  if ("response" in guard) return guard.response
  const parsed = await parseJson(request, sessionCreateSchema)
  if ("response" in parsed) return parsed.response
  try {
    const course = await prisma.course.findUnique({ where: { id: params.id } })
    if (course?.status !== "active") return error("課程不存在或已封存", 404)
    const active = await prisma.attendanceSession.findFirst({
      where: { courseId: params.id, status: "active" }
    })
    if (active) return error("此課程已有進行中的 Session", 409)
    // 開課場次與稽核同一交易：稽核失敗時不會留下沒有紀錄的場次。
    const session = await withAuditTransaction(async (tx, audit) => {
      const created = await tx.attendanceSession.create({
        data: {
          courseId: params.id,
          officialStartTime: new Date(parsed.data.officialStartTime),
          autoExpireMinutes: parsed.data.autoExpireMinutes,
          qrCodeValiditySeconds: parsed.data.qrCodeValiditySeconds,
          gracePeriodSeconds: parsed.data.gracePeriodSeconds,
          createdBy: guard.user.id
        }
      })
      await audit({
        eventType: "session_opened",
        actorId: guard.user.id,
        actorEmail: guard.user.email ?? "",
        target: { courseId: params.id, sessionId: created.id },
        newValue: {
          officialStartTime: parsed.data.officialStartTime,
          qrCodeValiditySeconds: parsed.data.qrCodeValiditySeconds,
          gracePeriodSeconds: parsed.data.gracePeriodSeconds
        }
      })
      return created
    })
    return json(session, { status: 201 })
  } catch (cause) {
    return handleRouteError(cause)
  }
}
