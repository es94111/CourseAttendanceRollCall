import { assertActorScope, lockActorUserRow } from "@/lib/actor-scope"
import { ApiRouteError, handleRouteError, json, parseJson, requireUser } from "@/lib/api"
import { withAuditTransaction } from "@/lib/audit"
import { lockCourse } from "@/lib/course-lifecycle"
import { handoffStream, handoffTasks } from "@/lib/handoff-inbox"
import { expireOverdueSessions } from "@/lib/session-expiry"
import { endOfTaipeiDay, todayCourseStart, toTaipeiDate } from "@/lib/time"
import { handoffSchema } from "@/lib/validation"

function unavailable() {
  return new ApiRouteError("本堂代開已結束或已收回", 404)
}

// 代開不是後台角色。每次取得投影都重新檢查登入者、委託與這一場點名。
// 不回傳學生資料、聯絡人或後台連結。
export async function GET(request: Request) {
  const guard = await requireUser("GET")
  if (guard.response) return guard.response
  try {
    if (new URL(request.url).searchParams.get("stream") === "1")
      return await handoffStream(request, guard.user.id)
    return json(await handoffTasks(request, guard.user.id))
  } catch (cause) {
    return handleRouteError(cause)
  }
}

export async function POST(request: Request) {
  const guard = await requireUser("POST")
  if (guard.response) return guard.response
  const actor = guard.user
  const parsed = await parseJson(request, handoffSchema, { userId: actor.id })
  if ("response" in parsed) return parsed.response
  const input = parsed.data
  const identity = { actorId: actor.id, actorEmail: actor.email ?? "" }
  try {
    if (input.action === "grant" && actor.role === "admin")
      await expireOverdueSessions([input.courseId])
    const result = await withAuditTransaction(
      async (tx, audit) => {
        // 使用者 → 課程 → 委託。與授課者自行開場、重開和封存共用同一把課程鎖。
        if (input.action === "start") {
          const initial = await tx.rollCallHandoff.findFirst({
            where: { id: input.id, recipientId: actor.id },
            select: { courseId: true, issuerId: true }
          })
          if (!initial) throw unavailable()
          // A 和 B 可能在不同課程互相委託。固定依 ID 取鎖，避免各自等對方。
          for (const userId of [actor.id, initial.issuerId].sort()) {
            if (!(await lockActorUserRow(tx, userId))) throw unavailable()
          }
          const course = await lockCourse(tx, initial.courseId, "manage")
          if (course?.status !== "active") throw unavailable()
          const now = new Date()
          const grant = await tx.rollCallHandoff.findFirst({
            where: {
              id: input.id,
              courseId: course.id,
              recipientId: actor.id,
              issuer: { role: "admin" },
              sessionId: null,
              expiresAt: { gt: now }
            }
          })
          if (!grant) throw unavailable()
          if (
            await tx.attendanceSession.findFirst({
              where: { courseId: course.id, status: "active" },
              select: { id: true }
            })
          )
            throw new ApiRouteError("此課程已在點名", 409)
          const { autoExpireMinutes, qrCodeValiditySeconds, gracePeriodSeconds } = grant
          const officialStartTime = todayCourseStart(course.startTime, now)
          const session = await tx.attendanceSession.create({
            data: {
              courseId: course.id,
              officialStartTime,
              autoExpireMinutes,
              qrCodeValiditySeconds,
              gracePeriodSeconds,
              createdBy: actor.id
            }
          })
          await tx.rollCallHandoff.update({
            where: { id: grant.id },
            data: {
              sessionId: session.id,
              expiresAt: new Date(session.createdAt.getTime() + autoExpireMinutes * 60000)
            }
          })
          await audit({
            ...identity,
            eventType: "session_opened",
            target: { courseId: course.id, sessionId: session.id },
            newValue: {
              handoffId: grant.id,
              officialStartTime: officialStartTime.toISOString(),
              autoExpireMinutes,
              qrCodeValiditySeconds,
              gracePeriodSeconds
            }
          })
          return { ok: true }
        }
        const scope = await assertActorScope(tx, actor, { permission: "session_open" })
        if (scope.role !== "admin") throw new ApiRouteError("僅限管理員委託代開", 403)
        if (input.action === "revoke") {
          const grant = await tx.rollCallHandoff.findUnique({ where: { id: input.id } })
          if (!grant) throw unavailable()
          await lockCourse(tx, grant.courseId, "manage")
          const removed = await tx.rollCallHandoff.deleteMany({ where: { id: input.id } })
          if (removed.count !== 1) throw unavailable()
          await audit({
            ...identity,
            eventType: "user_permissions_update",
            target: { courseId: grant.courseId, userId: grant.recipientId, handoff: "revoke" },
            oldValue: { handoffId: grant.id }
          })
          return { ok: true }
        }
        const recipients = await tx.user.findMany({
          where: { email: { equals: input.email, mode: "insensitive" } },
          take: 2,
          select: { id: true }
        })
        if (recipients.length !== 1 || recipients[0].id === actor.id)
          throw new ApiRouteError("請填寫另一位已登入過本站的 Google 帳號", 400)
        const recipientId = recipients[0].id
        const course = await lockCourse(tx, input.courseId, "manage")
        if (course?.status !== "active") throw new ApiRouteError("課程不存在或已封存", 404)
        const courseId = course.id
        if (
          await tx.attendanceSession.findFirst({
            where: { courseId, status: "active" },
            select: { id: true }
          })
        )
          throw new ApiRouteError("此課程已在點名", 409)
        const now = new Date()
        const previous = await tx.rollCallHandoff.findUnique({ where: { courseId } })
        if (previous && !previous.sessionId && previous.expiresAt > now)
          throw new ApiRouteError("請先收回原有委託", 409)
        if (previous) await tx.rollCallHandoff.delete({ where: { courseId } })
        const expiresAt = endOfTaipeiDay(toTaipeiDate(now) ?? "")
        if (!expiresAt) throw unavailable()
        const { autoExpireMinutes, qrCodeValiditySeconds, gracePeriodSeconds } = input
        const created = await tx.rollCallHandoff.create({
          data: {
            courseId,
            issuerId: actor.id,
            recipientId,
            expiresAt,
            autoExpireMinutes,
            qrCodeValiditySeconds,
            gracePeriodSeconds
          }
        })
        await audit({
          ...identity,
          eventType: "user_permissions_update",
          target: { courseId, courseName: course.name, userId: recipientId, handoff: "grant" },
          newValue: { handoffId: created.id, expiresAt: expiresAt.toISOString(), autoExpireMinutes }
        })
        return { ok: true }
      },
      { isolationLevel: "ReadCommitted" }
    )
    return json(result)
  } catch (cause) {
    return handleRouteError(cause, { userId: actor.id })
  }
}
