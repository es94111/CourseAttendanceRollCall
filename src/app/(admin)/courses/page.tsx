import Link from "next/link"
import { CourseForm } from "@/components/admin/CourseForm"
import { CourseListTable } from "@/components/admin/CourseListTable"
import { PageHeader } from "@/components/shared/PageHeader"
import { auth } from "@/lib/auth"
import { getPreferences } from "@/lib/i18n-server"
import { loadStaffPermissionContext } from "@/lib/permissions"
import { prisma } from "@/lib/prisma"

export default async function CoursesPage() {
  const { t } = await getPreferences()
  const session = await auth()
  const staff = session?.user
    ? await loadStaffPermissionContext(session.user.id, session.user.role)
    : null
  const courses = await prisma.course.findMany({
    where: {
      status: "active",
      ...(staff?.restrictedCourseIds ? { id: { in: staff.restrictedCourseIds } } : {})
    },
    include: { _count: { select: { enrollments: true } } },
    orderBy: { createdAt: "desc" }
  })
  return (
    <main className="shell">
      <PageHeader
        eyebrow={t("日常工作", "Daily work")}
        title={t("課程與點名", "Courses & roll call")}
        description={t(
          "從課程進入學生名單、開啟即時點名，並追蹤每一次出席結果。",
          "Open a course to manage its roster, start a live roll call, and track every attendance result."
        )}
      >
        <Link className="btn secondary" href="/courses/archived">
          {t("查看封存課程", "View archived courses")}
        </Link>
      </PageHeader>
      {staff?.permissions.course_create && <CourseForm />}
      <CourseListTable
        canDeleteCourse={staff?.permissions.course_delete ?? false}
        courses={courses.map((course) => ({
          id: course.id,
          name: course.name,
          dayOfWeek: course.dayOfWeek,
          startTime: course.startTime,
          endTime: course.endTime,
          lateThresholdMinutes: course.lateThresholdMinutes,
          enrolledCount: course._count.enrollments
        }))}
      />
    </main>
  )
}
