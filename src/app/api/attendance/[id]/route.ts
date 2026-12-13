import { assertActorScope } from "@/lib/actor-scope"
import {
  ApiRouteError,
  error,
  handleRouteError,
  json,
  parseJson,
  requirePermission,
  sessionAccessError
} from "@/lib/api"
import { resolveManualAttendedAt } from "@/lib/attendance-time"
import { withAuditTransaction } from "@/lib/audit"
import { lockAttendanceSession, lockEnrollment } from "@/lib/course-lifecycle"
import { prisma } from "@/lib/prisma"
import { safelyEnqueueRagicSync } from "@/lib/ragic-sync"
import { manualAttendanceSchema } from "@/lib/validation"

export async function PUT(request: Request, props: any) {
  const params = await props.params
  const guard = await requirePermission("attendance_override", "PUT")
  if ("response" in guard) return guard.response
  const parsed = await parseJson(request, manualAttendanceSchema)
  if ("response" in parsed) return parsed.response
  try {
    const existing = await prisma.attendanceRecord.findUnique({ where: { id: params.id } })
    if (existing) {
      const session = await prisma.attendanceSession.findUnique({
        where: { id: existing.sessionId },
        select: { status: true, courseId: true }
      })
      // 更新路徑比照新增路徑：已作廢場次不可再改紀錄（L7）。之前只有新增補登
      // 檢查 voided，更新路徑可改已作廢場次的紀錄，等於繞過作廢。
      if (session?.status === "voided") {
        return error("點名 Session 不存在或已作廢", 404)
      }
      if (session) {
        const accessError = sessionAccessError(guard.user, session.courseId)
        if (accessError) return accessError
      }
      const attendedAt = resolveManualAttendedAt({
        status: parsed.data.status,
        current: existing.attendedAt,
        sessionStatus: session?.status
      })
      const record = await withAuditTransaction(async (tx, audit) => {
        await assertActorScope(tx, guard.user, {
          permission: "attendance_override",
          courseId: session?.courseId,
          courseNotFoundMessage: "點名 Session 不存在"
        })
        // 交易內重查場次狀態（E L-2）：交易外的檢查與寫入之間，場次可能
        // 被作廢；只靠交易外檢查，作廢後仍可改紀錄。重查必須用既有紀錄的
        // sessionId（E-B1 回歸）：params.id 是出席紀錄 ID，拿它查場次
        // 永遠是 null，會讓所有更新都 404。先鎖列再讀（E L-1），作廢
        // 交易在寫入前無法插隊。
        const currentSession = await lockAttendanceSession(tx, existing.sessionId)
        if (!currentSession || currentSession.status === "voided") {
          throw new ApiRouteError("點名 Session 不存在或已作廢", 404, {
            code: "NOT_FOUND"
          })
        }
        const updated = await tx.attendanceRecord.update({
          where: { id: params.id },
          data: { status: parsed.data.status, attendedAt, isManual: true }
        })
        await audit({
          eventType: "manual_attendance_override",
          actorId: guard.user.id,
          actorEmail: guard.user.email ?? "",
          target: {
            attendanceRecordId: updated.id,
            sessionId: updated.sessionId,
            studentId: updated.studentId
          },
          oldValue: existing,
          newValue: updated,
          reason: parsed.data.reason
        })
        return updated
      })
      await safelyEnqueueRagicSync(record.sessionId, record.studentId)
      return json(record)
    }
    if (!parsed.data.sessionId || !parsed.data.studentId) {
      return error("新增補登需要 sessionId 與 studentId", 400)
    }
    const { sessionId, studentId } = parsed.data
    const session = await prisma.attendanceSession.findUnique({
      where: { id: sessionId },
      select: { courseId: true, status: true }
    })
    if (!session || session.status === "voided") {
      return error("點名 Session 不存在或已作廢", 404)
    }
    const accessError = sessionAccessError(guard.user, session.courseId)
    if (accessError) return accessError
    const enrollment = await prisma.courseEnrollment.findUnique({
      where: {
        studentId_courseId: {
          studentId,
          courseId: session.courseId
        }
      }
    })
    if (!enrollment) return error("學生未選修此課程", 400)
    const record = await withAuditTransaction(async (tx, audit) => {
      await assertActorScope(tx, guard.user, {
        permission: "attendance_override",
        courseId: session.courseId,
        courseNotFoundMessage: "點名 Session 不存在"
      })
      // 交易內重查場次狀態（E L-2）：交易外的檢查與寫入之間場次可能被作廢。
      // 先鎖列再讀（E L-1），作廢交易在寫入前無法插隊。
      const currentSession = await lockAttendanceSession(tx, sessionId)
      if (!currentSession || currentSession.status === "voided") {
        throw new ApiRouteError("點名 Session 不存在或已作廢", 404, {
          code: "NOT_FOUND"
        })
      }
      // 交易內重查選課（E Low-1）：與主點名流程的 E L2 同理，交易外的
      // 選課檢查與寫入之間學生可能被退選；以 FOR SHARE 鎖選課列重查，
      // 退選交易在寫入前無法插隊。錯誤與交易外檢查一致（400、無代碼）。
      const enrolledInTransaction = await lockEnrollment(tx, studentId, session.courseId)
      if (!enrolledInTransaction) {
        throw new ApiRouteError("學生未選修此課程", 400)
      }
      const created = await tx.attendanceRecord.create({
        data: {
          id: params.id,
          sessionId,
          studentId,
          status: parsed.data.status,
          isManual: true,
          attendedAt: resolveManualAttendedAt({
            status: parsed.data.status,
            current: null,
            sessionStatus: session.status
          })
        }
      })
      await audit({
        eventType: "manual_attendance_override",
        actorId: guard.user.id,
        actorEmail: guard.user.email ?? "",
        target: {
          attendanceRecordId: created.id,
          sessionId: created.sessionId,
          studentId: created.studentId
        },
        oldValue: existing,
        newValue: created,
        reason: parsed.data.reason
      })
      return created
    })
    await safelyEnqueueRagicSync(record.sessionId, record.studentId)
    return json(record)
  } catch (cause) {
    return handleRouteError(cause)
  }
}
