import { assertActorScope } from "@/lib/actor-scope"
import { handleRouteError, json, parseJson, requirePermission, requireStaff } from "@/lib/api"
import { withAuditTransaction } from "@/lib/audit"
import { prisma } from "@/lib/prisma"
import { getClientIpMetadata } from "@/lib/request-ip"
import { serializeCourse } from "@/lib/serializers"
import { courseSchema } from "@/lib/validation"

export async function GET() {
  const guard = await requireStaff("GET")
  if ("response" in guard) return guard.response
  try {
    const courses = await prisma.course.findMany({
      where: {
        status: "active",
        // 受限使用者只看得到自己可存取的課程。
        ...(guard.user.restrictedCourseIds ? { id: { in: guard.user.restrictedCourseIds } } : {})
      },
      include: { _count: { select: { enrollments: true } } },
      orderBy: { createdAt: "desc" }
    })
    return json(courses.map(serializeCourse))
  } catch (cause) {
    return handleRouteError(cause)
  }
}

export async function POST(request: Request) {
  const guard = await requirePermission("course_create", "POST")
  if ("response" in guard) return guard.response
  const parsed = await parseJson(request, courseSchema)
  if ("response" in parsed) return parsed.response
  try {
    // 建立與稽核同一交易：稽核失敗時課程不會建立。
    const course = await withAuditTransaction(async (tx, audit) => {
      // 交易內重查權限（L8）：路由層守衛是請求開頭的快照，權限若在解析
      // 請求內容期間被收回，舊程式仍會建課；此處以交易當下權限為準。
      // 回傳值不得丟棄（E L-3）：受限建立者是否寫 courseAccess，必須以
      // 交易當下的 restrictedCourseIds 為準，而不是請求開頭的快照。
      const scope = await assertActorScope(tx, guard.user, { permission: "course_create" })
      const created = await tx.course.create({ data: parsed.data })
      // 受課程限制的建立者：新課程原子加入其授權清單，否則課程一建好就對建立者
      // 變成 404，還得等管理員逐門補授權才能繼續作業。
      if (scope.restrictedCourseIds) {
        await tx.courseAccess.create({
          data: { userId: guard.user.id, courseId: created.id }
        })
      }
      await audit({
        eventType: "course_create",
        actorId: guard.user.id,
        actorEmail: guard.user.email ?? "",
        target: { courseId: created.id, courseName: created.name },
        newValue: {
          name: created.name,
          dayOfWeek: created.dayOfWeek,
          startTime: created.startTime,
          endTime: created.endTime,
          lateThresholdMinutes: created.lateThresholdMinutes,
          status: created.status
        },
        ipAddress: getClientIpMetadata(request.headers).ipAddress,
        userAgent: request.headers.get("user-agent")
      })
      return created
    })
    return json(serializeCourse(course), { status: 201 })
  } catch (cause) {
    return handleRouteError(cause)
  }
}
