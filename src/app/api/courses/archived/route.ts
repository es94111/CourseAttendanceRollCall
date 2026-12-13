import { handleRouteError, json, requireStaff } from "@/lib/api"
import { prisma } from "@/lib/prisma"
import { serializeCourse } from "@/lib/serializers"

export async function GET() {
  const guard = await requireStaff("GET")
  if ("response" in guard) return guard.response
  try {
    const courses = await prisma.course.findMany({
      where: {
        status: "archived",
        ...(guard.user.restrictedCourseIds ? { id: { in: guard.user.restrictedCourseIds } } : {})
      },
      include: { _count: { select: { enrollments: true } } },
      orderBy: { updatedAt: "desc" }
    })
    return json(courses.map(serializeCourse))
  } catch (cause) {
    return handleRouteError(cause)
  }
}
