import Link from "next/link"
import { DeleteArchivedCourseButton } from "@/components/admin/DeleteArchivedCourseButton"
import { DataTable } from "@/components/shared/DataTable"
import { PageHeader } from "@/components/shared/PageHeader"
import { auth } from "@/lib/auth"
import { formatDateTimeForLocale } from "@/lib/i18n"
import { getPreferences } from "@/lib/i18n-server"
import { loadStaffPermissionContext } from "@/lib/permissions"
import { prisma } from "@/lib/prisma"

export default async function ArchivedCoursesPage() {
  const { locale, t } = await getPreferences()
  const session = await auth()
  const staff = session?.user
    ? await loadStaffPermissionContext(session.user.id, session.user.role)
    : null
  const canDeleteCourse = staff?.permissions.course_delete ?? false
  const courses = await prisma.course.findMany({
    where: {
      status: "archived",
      ...(staff?.restrictedCourseIds ? { id: { in: staff.restrictedCourseIds } } : {})
    }
  })
  return (
    <main className="shell">
      <PageHeader
        eyebrow={t("歷史資料", "History")}
        title={t("封存課程", "Archived courses")}
        description={t(
          "封存課程為唯讀；只有確定不再需要稽核資料時才永久刪除。",
          "Archived courses are read-only. Delete one permanently only when its audit data is no longer needed."
        )}
        backHref="/courses"
        backLabel={t("返回課程", "Back to courses")}
      />
      <section className="panel data-panel">
        <div className="panel-header">
          <div>
            <h2>{t("課程清單", "Course list")}</h2>
            <p>
              {t(
                `共 ${courses.length} 門已封存課程`,
                `${courses.length} archived ${courses.length === 1 ? "course" : "courses"}`
              )}
            </p>
          </div>
        </div>
        {courses.length === 0 ? (
          <div className="empty-state compact">
            <span className="empty-icon" aria-hidden>
              ✓
            </span>
            <h2>{t("目前沒有封存課程", "No archived courses")}</h2>
            <p>{t("封存後的課程會出現在這裡。", "Courses appear here after they are archived.")}</p>
          </div>
        ) : (
          <DataTable
            rows={courses}
            columns={[
              {
                key: "name",
                header: t("課程", "Course"),
                render: (row) => <Link href={`/courses/${row.id}`}>{row.name}</Link>
              },
              {
                key: "time",
                header: t("時間", "Time"),
                render: (row) => `${row.startTime}–${row.endTime}`
              },
              {
                key: "updated",
                header: t("最後更新", "Last updated"),
                render: (row) => formatDateTimeForLocale(row.updatedAt, locale)
              },
              {
                key: "actions",
                header: t("操作", "Actions"),
                render: (row) =>
                  canDeleteCourse ? (
                    <DeleteArchivedCourseButton courseId={row.id} courseName={row.name} />
                  ) : (
                    <span className="text-muted">{t("僅供檢視", "View only")}</span>
                  )
              }
            ]}
          />
        )}
      </section>
    </main>
  )
}
