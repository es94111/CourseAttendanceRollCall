import { StudentDirectory } from "@/components/admin/StudentDirectory"
import { StudentImportDialog } from "@/components/admin/StudentImportDialog"
import { PageHeader } from "@/components/shared/PageHeader"
import { auth } from "@/lib/auth"
import { getPreferences } from "@/lib/i18n-server"
import { canAccessCourse, loadStaffPermissionContext } from "@/lib/permissions"
import { prisma } from "@/lib/prisma"
import { findStudentIdsOutsideCourseScope, visibleStudentWhere } from "@/lib/student-scope"

export default async function StudentsPage() {
  const { t } = await getPreferences()
  const session = await auth()
  const staff = session?.user
    ? await loadStaffPermissionContext(session.user.id, session.user.role)
    : null
  const permissions = staff?.permissions
  // 受限使用者只看得到自己可存取課程的學生；其中仍有其他課程選課或紀錄的學生
  // 不能由其編輯／刪除，按鈕會停用（API 仍會在交易內再檢查一次）。
  const restrictedCourseIds = staff ? staff.restrictedCourseIds : []
  const isScoped = restrictedCourseIds !== null
  const visibleWhere = visibleStudentWhere(restrictedCourseIds)
  const students = await prisma.student.findMany({
    where: visibleWhere,
    include: { enrollments: { include: { course: true } } },
    orderBy: [{ studentCode: "asc" }, { name: "asc" }]
  })
  const adminOnlyIds = await findStudentIdsOutsideCourseScope(
    prisma,
    restrictedCourseIds,
    visibleWhere
  )
  const linkedCount = students.filter((student) => Boolean(student.googleEmail)).length
  return (
    <main className="shell">
      <PageHeader
        eyebrow={t("日常工作", "Daily work")}
        title={t("學生名冊", "Student roster")}
        description={
          isScoped
            ? t(
                "這裡列出你可管理課程的學生。要加入其他課程的既有學生，請到課程頁面搜尋。",
                "Students in the courses you manage. To add an existing student from another course, search from the course page."
              )
            : t(
                "集中維護學生身分、Google 帳號綁定狀態與選課資訊。",
                "Manage student identities, Google account links and enrollments in one place."
              )
        }
      />
      <section className="stat-grid student-summary">
        <div className="stat-card">
          <span>{t("學生總數", "Total students")}</span>
          <strong>{students.length}</strong>
        </div>
        <div className="stat-card">
          <span>{t("已綁定 Google 帳號", "Linked Google accounts")}</span>
          <strong>{linkedCount}</strong>
        </div>
        <div className="stat-card">
          <span>{t("待綁定", "Not linked yet")}</span>
          <strong>{students.length - linkedCount}</strong>
        </div>
      </section>
      {/* 不指定課程的匯入會建立尚未選課的學生，受限使用者看不到，因此只在課程頁提供。 */}
      {permissions?.student_create && !isScoped && <StudentImportDialog />}
      <StudentDirectory
        scoped={isScoped}
        canUpdate={permissions?.student_update ?? false}
        canDelete={permissions?.student_delete ?? false}
        students={students.map((student) => ({
          id: student.id,
          studentCode: student.studentCode,
          name: student.name,
          googleEmail: student.googleEmail,
          adminOnly: adminOnlyIds.has(student.id),
          // 受限使用者在名冊中只會看到自己可存取課程的選課關係。
          courses: student.enrollments
            .filter(({ course }) =>
              staff ? canAccessCourse(staff.restrictedCourseIds, course.id) : false
            )
            .map(({ course }) => ({ id: course.id, name: course.name }))
        }))}
      />
    </main>
  )
}
