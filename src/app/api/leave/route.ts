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
import { withAuditTransaction } from "@/lib/audit"
import { lockAttendanceSession, lockEnrollment } from "@/lib/course-lifecycle"
import { prisma } from "@/lib/prisma"
import { safelyEnqueueRagicSync } from "@/lib/ragic-sync"
import { leaveSchema } from "@/lib/validation"

export async function POST(request: Request) {
  const guard = await requirePermission("attendance_override", "POST")
  if ("response" in guard) return guard.response
  const parsed = await parseJson(request, leaveSchema)
  if ("response" in parsed) return parsed.response
  try {
    const session = await prisma.attendanceSession.findUnique({
      where: { id: parsed.data.sessionId },
      select: { courseId: true, status: true }
    })
    if (!session || session.status === "voided") return error("點名 Session 不存在或已作廢", 404)
    const accessError = sessionAccessError(guard.user, session.courseId)
    if (accessError) return accessError
    const enrollment = await prisma.courseEnrollment.findUnique({
      where: {
        studentId_courseId: {
          studentId: parsed.data.studentId,
          courseId: session.courseId
        }
      }
    })
    if (!enrollment) return error("學生未選修此課程", 400)

    const existingRecord = await prisma.attendanceRecord.findUnique({
      where: {
        sessionId_studentId: {
          sessionId: parsed.data.sessionId,
          studentId: parsed.data.studentId
        }
      }
    })

    const { record } = await withAuditTransaction(async (tx, audit) => {
      await assertActorScope(tx, guard.user, {
        permission: "attendance_override",
        courseId: session.courseId,
        courseNotFoundMessage: "點名 Session 不存在"
      })
      // 交易內重查場次狀態（E L-2）：交易外的檢查與寫入之間，場次可能
      // 被作廢；只靠交易外檢查，作廢後仍可新增請假與出席紀錄。先鎖列
      // 再讀（E L-1），作廢交易在寫入前無法插隊。
      const currentSession = await lockAttendanceSession(tx, parsed.data.sessionId)
      if (!currentSession || currentSession.status === "voided") {
        throw new ApiRouteError("點名 Session 不存在或已作廢", 404, {
          code: "NOT_FOUND"
        })
      }
      // 交易內重查選課（E Low-1）：與手動補登新增路徑同理，交易外的
      // 選課檢查與寫入之間學生可能被退選；以 FOR SHARE 鎖選課列重查，
      // 退選交易在寫入前無法插隊。錯誤與交易外檢查一致（400、無代碼）。
      const enrolledInTransaction = await lockEnrollment(
        tx,
        parsed.data.studentId,
        session.courseId
      )
      if (!enrolledInTransaction) {
        throw new ApiRouteError("學生未選修此課程", 400)
      }
      const leave = await tx.leaveRecord.create({
        data: { ...parsed.data, createdBy: guard.user.id }
      })
      const record = await tx.attendanceRecord.upsert({
        where: {
          sessionId_studentId: {
            sessionId: parsed.data.sessionId,
            studentId: parsed.data.studentId
          }
        },
        create: {
          sessionId: parsed.data.sessionId,
          studentId: parsed.data.studentId,
          status: "leave",
          isManual: true,
          attendedAt: null
        },
        // 保留既有的 attendedAt：改為請假不應讓先前的簽到時間無法回溯，
        // Ragic 端仍會依 status 送出空白的實際簽到時間。
        update: { status: "leave", isManual: true }
      })
      // 請假紀錄與稽核同一交易：稽核失敗時整筆請假與出席列異動一起回滾。
      await audit({
        eventType: "leave_record_add",
        actorId: guard.user.id,
        actorEmail: guard.user.email ?? "",
        target: { leaveRecordId: leave.id, attendanceRecordId: record.id },
        oldValue: existingRecord,
        newValue: record,
        reason: parsed.data.reason
      })
      return { leave, record }
    })
    await safelyEnqueueRagicSync(record.sessionId, record.studentId)
    return json({ message: "請假記錄已新增" }, { status: 201 })
  } catch (cause) {
    return handleRouteError(cause)
  }
}
