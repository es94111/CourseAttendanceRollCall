import { assertAdminRemains, withPermissionTransaction } from "@/lib/admin-users"
import { ApiRouteError, error, handleRouteError, json, requirePermission } from "@/lib/api"
import { safelyResyncStudentRagicSync } from "@/lib/ragic-sync"
import {
  isStudentWithinCourseScope,
  loadStudentCourseFootprint,
  STUDENT_DELETE_OUT_OF_SCOPE_MESSAGE
} from "@/lib/student-scope"

export async function DELETE(request: Request, props: any) {
  const params = await props.params
  const guard = await requirePermission("student_delete", "DELETE")
  if ("response" in guard) return guard.response
  try {
    const url = new URL(request.url)
    if (url.searchParams.get("confirmed") !== "true") return error("需二次確認刪除個資", 400)
    // 個資刪除與稽核同一交易：稽核失敗時不會留下已刪除但沒有紀錄的資料。
    await withPermissionTransaction(guard.user, "student_delete", async (tx, audit, scope) => {
      const student = await tx.student.findUnique({
        where: { id: params.id },
        include: { user: { select: { role: true } } }
      })
      if (!student) throw new ApiRouteError("學生不存在", 404)
      if (student.userId === guard.user.id) {
        throw new ApiRouteError("不可透過學生資料刪除自己的管理員帳號", 400)
      }
      // 個資刪除會去識別化學生在所有課程的出席紀錄；受課程限制的使用者不得
      // 影響自己無權存取課程的資料。範圍以交易當下的課程清單為準。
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
      // 同完整刪除：綁定工作人員帳號時，個資刪除會一併刪除該帳號，僅管理員可為。
      if (
        student.userId &&
        student.user &&
        student.user.role !== "student" &&
        scope.role !== "admin"
      ) {
        throw new ApiRouteError("學生綁定的帳號為工作人員帳號，僅管理員可刪除", 403)
      }
      await assertAdminRemains(tx, student.user?.role)
      if (student.userId) await tx.user.delete({ where: { id: student.userId } })
      await tx.student.update({
        where: { id: params.id },
        data: { googleEmail: null, userId: null, name: "已刪除個資" }
      })
      await tx.attendanceRecord.updateMany({
        where: { studentId: params.id },
        data: { ipAddress: null, ipCountry: null, ipCountryName: null, userAgent: null }
      })
      await audit({
        eventType: "delete_student_data",
        actorId: guard.user.id,
        actorEmail: guard.user.email ?? "",
        target: { studentId: params.id, studentCode: student.studentCode }
      })
    })
    // 匿名化後 Ragic 仍留有舊姓名，重新排入同步讓副本跟上（未設定 Ragic 時為 no-op）。
    await safelyResyncStudentRagicSync(params.id)
    return json({ message: "學生個人資料已刪除" })
  } catch (cause) {
    return handleRouteError(cause)
  }
}
