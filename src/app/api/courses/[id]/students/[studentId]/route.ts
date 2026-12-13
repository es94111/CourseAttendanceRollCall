import { assertActorScope } from "@/lib/actor-scope"
import { courseAccessError, handleRouteError, json, requirePermission } from "@/lib/api"
import { withAuditTransaction } from "@/lib/audit"
import { getClientIpMetadata } from "@/lib/request-ip"

export async function DELETE(request: Request, props: any) {
  const params = await props.params
  const guard = await requirePermission("student_update", "DELETE")
  if ("response" in guard) return guard.response
  const accessError = courseAccessError(guard.user, params.id)
  if (accessError) return accessError
  try {
    // 移除名單與稽核同一交易：稽核失敗時移除會回滾。
    await withAuditTransaction(async (tx, audit) => {
      await assertActorScope(tx, guard.user, {
        permission: "student_update",
        courseId: params.id
      })
      const student = await tx.student.findUnique({
        where: { id: params.studentId },
        select: { name: true, studentCode: true }
      })
      const removed = await tx.courseEnrollment.deleteMany({
        where: { courseId: params.id, studentId: params.studentId }
      })
      await audit({
        eventType: "enrollment_remove",
        actorId: guard.user.id,
        actorEmail: guard.user.email ?? "",
        target: {
          courseId: params.id,
          studentId: params.studentId,
          studentName: student?.name ?? null,
          studentCode: student?.studentCode ?? null,
          removed: removed.count > 0
        },
        ipAddress: getClientIpMetadata(request.headers).ipAddress,
        userAgent: request.headers.get("user-agent")
      })
    })
    return json({ message: "學生已從課程移除" })
  } catch (cause) {
    return handleRouteError(cause)
  }
}
