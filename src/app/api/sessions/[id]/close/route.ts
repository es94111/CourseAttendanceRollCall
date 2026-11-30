import { ApiRouteError, error, handleRouteError, json, requireAdmin } from "@/lib/api"
import { lockCourse } from "@/lib/course-lifecycle"
import { prisma } from "@/lib/prisma"
import { safelyFinalizeSessionRagicSync } from "@/lib/ragic-sync"

export async function POST(_request: Request, props: any) {
  const params = await props.params
  const guard = await requireAdmin()
  if ("response" in guard) return guard.response
  try {
    const existing = await prisma.attendanceSession.findUnique({
      where: { id: params.id },
      select: { courseId: true }
    })
    if (!existing) return error("點名 Session 不存在", 404)
    await prisma.$transaction(
      async (tx) => {
        const course = await lockCourse(tx, existing.courseId, "manage")
        if (!course) throw new ApiRouteError("點名 Session 不存在", 404)
        const session = await tx.attendanceSession.findUnique({
          where: { id: params.id },
          select: { status: true }
        })
        if (!session) throw new ApiRouteError("點名 Session 不存在", 404)
        if (session.status === "voided")
          throw new ApiRouteError("已作廢的 Session 無法變更狀態", 400)
        await tx.attendanceSession.update({ where: { id: params.id }, data: { status: "closed" } })
      },
      { isolationLevel: "ReadCommitted" }
    )
    await safelyFinalizeSessionRagicSync(params.id)
    return json({ message: "點名已關閉" })
  } catch (cause) {
    return handleRouteError(cause)
  }
}
