import { assertActorScope } from "@/lib/actor-scope"
import { assertAdminRemains, withPermissionTransaction } from "@/lib/admin-users"
import {
  ApiRouteError,
  error,
  handleRouteError,
  json,
  parseJson,
  requirePermission
} from "@/lib/api"
import { withAuditTransaction } from "@/lib/audit"
import { normalizeEmail } from "@/lib/email"
import { getClientIpMetadata } from "@/lib/request-ip"
import {
  isStudentWithinCourseScope,
  loadStudentCourseFootprint,
  STUDENT_DELETE_OUT_OF_SCOPE_MESSAGE,
  STUDENT_EDIT_OUT_OF_SCOPE_MESSAGE
} from "@/lib/student-scope"
import { studentSchema } from "@/lib/validation"

export async function PATCH(request: Request, props: any) {
  const params = await props.params
  const guard = await requirePermission("student_update", "PATCH")
  if ("response" in guard) return guard.response
  const parsed = await parseJson(request, studentSchema)
  if ("response" in parsed) return parsed.response
  try {
    const studentCode = parsed.data.studentCode || null
    const googleEmail = normalizeEmail(parsed.data.googleEmail)
    // 學生資料更新與稽核同一交易：前像（existing）在交易內讀取，變更判定與
    // oldValue 才不會被並行編輯污染；稽核失敗時更新會回滾。
    const student = await withAuditTransaction(async (tx, audit) => {
      // 以交易當下的權限與課程範圍為準，不沿用請求開頭讀到的快照。
      const scope = await assertActorScope(tx, guard.user, { permission: "student_update" })
      const existing = await tx.student.findUnique({ where: { id: params.id } })
      if (!existing) throw new ApiRouteError("學生不存在", 404)
      // 受課程限制的使用者只能編輯完全落在自己課程範圍內的學生：姓名、學號與 Email
      // 都是跨課程共用的身分資料，改 Email 還會解除／改綁學生的登入身分，不可讓無權
      // 存取該課程的人影響其他課程的點名。
      if (scope.restrictedCourseIds) {
        const footprint = await loadStudentCourseFootprint(tx, existing.id)
        if (!isStudentWithinCourseScope(scope.restrictedCourseIds, footprint)) {
          throw new ApiRouteError(STUDENT_EDIT_OUT_OF_SCOPE_MESSAGE, 403, {
            code: "FORBIDDEN",
            userId: guard.user.id,
            userEmail: guard.user.email ?? undefined,
            studentId: existing.id
          })
        }
      }
      const userId = googleEmail && existing.googleEmail === googleEmail ? existing.userId : null
      // 解綁包含兩種情形：清空 Email，以及改成其他 Email 導致既有帳號連結被清除。
      const unbinding = Boolean(
        (existing.googleEmail || existing.userId) && (!googleEmail || (existing.userId && !userId))
      )
      const oldFields = {
        studentCode: existing.studentCode,
        name: existing.name,
        googleEmail: existing.googleEmail,
        userId: existing.userId
      }
      const newFields = { studentCode, name: parsed.data.name, googleEmail, userId }
      const changedKeys = (Object.keys(newFields) as Array<keyof typeof newFields>).filter(
        (key) => newFields[key] !== oldFields[key]
      )
      const updated = await tx.student.update({
        where: { id: params.id },
        data: {
          studentCode,
          name: parsed.data.name,
          googleEmail,
          userId
        }
      })
      if (changedKeys.length > 0) {
        await audit({
          eventType: "student_update",
          actorId: guard.user.id,
          actorEmail: guard.user.email ?? "",
          target: {
            studentId: existing.id,
            studentCode: existing.studentCode,
            studentName: existing.name
          },
          oldValue: Object.fromEntries(changedKeys.map((key) => [key, oldFields[key]])),
          newValue: Object.fromEntries(changedKeys.map((key) => [key, newFields[key]])),
          ipAddress: getClientIpMetadata(request.headers).ipAddress,
          userAgent: request.headers.get("user-agent")
        })
      }
      if (unbinding) {
        await audit({
          eventType: "student_email_unbind",
          actorId: guard.user.id,
          actorEmail: guard.user.email ?? "",
          target: {
            studentId: existing.id,
            studentCode: existing.studentCode,
            studentName: existing.name
          },
          oldValue: { googleEmail: existing.googleEmail, userId: existing.userId },
          newValue: { googleEmail: googleEmail ?? null, userId: null },
          ipAddress: getClientIpMetadata(request.headers).ipAddress,
          userAgent: request.headers.get("user-agent")
        })
      }
      return updated
    })
    return json(student)
  } catch (cause: any) {
    if (cause?.code === "P2002") return error("學號或 Google Email 已存在", 409)
    if (cause?.code === "P2025") return error("學生不存在", 404)
    return handleRouteError(cause)
  }
}

export async function DELETE(request: Request, props: any) {
  const params = await props.params
  const guard = await requirePermission("student_delete", "DELETE")
  if ("response" in guard) return guard.response
  try {
    const url = new URL(request.url)
    if (url.searchParams.get("confirmed") !== "true") return error("需二次確認刪除學生", 400)
    await withPermissionTransaction(guard.user, "student_delete", async (tx, audit, scope) => {
      const student = await tx.student.findUnique({
        where: { id: params.id },
        include: { user: { select: { role: true } } }
      })
      if (!student) throw new ApiRouteError("學生不存在", 404)
      if (student.userId === guard.user.id) {
        throw new ApiRouteError("不可透過刪除學生刪除自己的管理員帳號", 400)
      }
      // 刪除會移除學生在所有課程的出席與請假紀錄；受課程限制的使用者不得藉此
      // 刪掉自己無權存取課程的資料。範圍以交易當下的課程清單為準。
      if (scope.restrictedCourseIds) {
        const footprint = await loadStudentCourseFootprint(tx, student.id)
        if (!isStudentWithinCourseScope(scope.restrictedCourseIds, footprint)) {
          throw new ApiRouteError(STUDENT_DELETE_OUT_OF_SCOPE_MESSAGE, 403, {
            code: "FORBIDDEN",
            userId: guard.user.id,
            userEmail: guard.user.email ?? undefined,
            studentId: student.id
          })
        }
      }
      // 學生綁定的若是工作人員帳號（user／admin），刪除學生會連同刪除該帳號；
      // 帳號管理屬管理員專屬，非管理員即使有 student_delete 也不得藉此刪除工作人員帳號。
      if (
        student.userId &&
        student.user &&
        student.user.role !== "student" &&
        scope.role !== "admin"
      ) {
        throw new ApiRouteError("學生綁定的帳號為工作人員帳號，僅管理員可刪除", 403)
      }
      await assertAdminRemains(tx, student.user?.role)
      // 刪除與稽核同一交易：先留下被刪學生的快照摘要，稽核失敗時刪除會回滾。
      await audit({
        eventType: "student_delete",
        actorId: guard.user.id,
        actorEmail: guard.user.email ?? "",
        target: {
          studentId: student.id,
          studentCode: student.studentCode,
          studentName: student.name
        },
        oldValue: {
          studentCode: student.studentCode,
          name: student.name,
          googleEmail: student.googleEmail,
          userId: student.userId,
          linkedUserRole: student.user?.role ?? null
        },
        ipAddress: getClientIpMetadata(request.headers).ipAddress,
        userAgent: request.headers.get("user-agent")
      })
      await tx.attendanceRecord.deleteMany({ where: { studentId: params.id } })
      await tx.leaveRecord.deleteMany({ where: { studentId: params.id } })
      await tx.courseEnrollment.deleteMany({ where: { studentId: params.id } })
      await tx.student.delete({ where: { id: params.id } })

      if (student.userId) {
        await tx.session.deleteMany({ where: { userId: student.userId } })
        await tx.account.deleteMany({ where: { userId: student.userId } })
        await tx.user.delete({ where: { id: student.userId } })
      }
    })

    return json({ message: "學生已刪除" })
  } catch (cause: any) {
    if (cause?.code === "P2025") return error("學生不存在", 404)
    return handleRouteError(cause)
  }
}
