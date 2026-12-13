import { assertActorScope } from "@/lib/actor-scope"
import {
  ApiRouteError,
  courseAccessError,
  handleRouteError,
  json,
  parseJson,
  requirePermission,
  requireStaff
} from "@/lib/api"
import { withAuditTransaction } from "@/lib/audit"
import { lockCourse } from "@/lib/course-lifecycle"
import { prisma } from "@/lib/prisma"
import { toTaipeiIso } from "@/lib/time"
import { sessionCreateSchema } from "@/lib/validation"

export async function GET(_request: Request, props: any) {
  const params = await props.params
  const guard = await requireStaff("GET")
  if ("response" in guard) return guard.response
  const accessError = courseAccessError(guard.user, params.id)
  if (accessError) return accessError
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
  const guard = await requirePermission("session_open", "POST")
  if ("response" in guard) return guard.response
  const accessError = courseAccessError(guard.user, params.id)
  if (accessError) return accessError
  const parsed = await parseJson(request, sessionCreateSchema)
  if ("response" in parsed) return parsed.response
  try {
    // 開課場次與稽核同一交易：稽核失敗時不會留下沒有紀錄的場次。
    const session = await withAuditTransaction(
      async (tx, audit) => {
        await assertActorScope(tx, guard.user, {
          permission: "session_open",
          courseId: params.id
        })
        const course = await lockCourse(tx, params.id, "manage")
        if (course?.status !== "active") throw new ApiRouteError("課程不存在或已封存", 404)
        const active = await tx.attendanceSession.findFirst({
          where: { courseId: params.id, status: "active" },
          select: { id: true }
        })
        if (active) throw new ApiRouteError("此課程已有進行中的 Session", 409)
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
      },
      { isolationLevel: "ReadCommitted" }
    )
    return json(session, { status: 201 })
  } catch (cause) {
    return handleRouteError(cause)
  }
}
