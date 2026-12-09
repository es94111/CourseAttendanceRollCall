import Link from "next/link"
import { notFound } from "next/navigation"
import { ArchiveCourseButton } from "@/components/admin/ArchiveCourseButton"
import { CourseForm } from "@/components/admin/CourseForm"
import { CourseStudentTable } from "@/components/admin/CourseStudentTable"
import { ExistingStudentPicker } from "@/components/admin/ExistingStudentPicker"
import { OpenSessionForm } from "@/components/admin/OpenSessionForm"
import { StudentImportDialog } from "@/components/admin/StudentImportDialog"
import { StudentManager } from "@/components/admin/StudentManager"
import { DataTable } from "@/components/shared/DataTable"
import { PageHeader } from "@/components/shared/PageHeader"
import { auth } from "@/lib/auth"
import { formatDateTimeForLocale, weekdayLabel } from "@/lib/i18n"
import { getPreferences } from "@/lib/i18n-server"
import { canAccessCourse, loadStaffPermissionContext } from "@/lib/permissions"
import { prisma } from "@/lib/prisma"
import { sessionStatusLabel } from "@/lib/status-label"
import { findStudentIdsOutsideCourseScope } from "@/lib/student-scope"

export default async function CourseDetailPage(props: any) {
  const params = await props.params
  const { locale, t } = await getPreferences()
  const session = await auth()
  const staff = session?.user
    ? await loadStaffPermissionContext(session.user.id, session.user.role)
    : null
  // 受限使用者存取清單外課程時與不存在相同（notFound），避免洩漏課程存在。
  if (!staff || !canAccessCourse(staff.restrictedCourseIds, params.id)) notFound()
  const permissions = staff.permissions
  const course = await prisma.course.findUnique({
    where: { id: params.id },
    include: {
      enrollments: { include: { student: true } },
      sessions: { orderBy: { createdAt: "desc" } }
    }
  })
  if (!course) notFound()
  const readonly = course.status === "archived"
  // 同時選修其他（操作者無權存取）課程的學生只能由管理員編輯或刪除個資：按鈕停用，
  // API 也會在交易內再檢查一次。
  const adminOnlyIds = await findStudentIdsOutsideCourseScope(prisma, staff.restrictedCourseIds, {
    enrollments: { some: { courseId: course.id } }
  })
  const activeSession = course.sessions.find((session) => session.status === "active")
  const sessionsWithOrder = course.sessions.map((session) => ({
    ...session,
    order: course.sessions.filter((item) => item.createdAt <= session.createdAt).length
  }))
  return (
    <main className="shell">
      <PageHeader
        eyebrow={readonly ? t("封存課程", "Archived course") : t("課程工作區", "Course workspace")}
        title={course.name}
        description={
          readonly
            ? t(
                "此課程已封存，目前只能查看名單、歷史點名與出席統計。",
                "This course is archived. You can only view its roster, past roll calls and attendance statistics."
              )
            : t(
                "依序確認點名時間、管理學生名單，再開始本次點名。",
                "Confirm the roll-call time, manage the roster, then start this roll call."
              )
        }
        backHref={readonly ? "/courses/archived" : "/courses"}
        backLabel={
          readonly
            ? t("返回封存課程", "Back to archived courses")
            : t("返回課程列表", "Back to courses")
        }
      >
        <Link className="btn" href={`/statistics/${course.id}`}>
          {t("出席統計", "Attendance statistics")}
        </Link>
        {!readonly && permissions.course_delete && (
          <ArchiveCourseButton courseId={course.id} redirectTo="/courses" />
        )}
      </PageHeader>

      <section className="course-overview" aria-label={t("課程摘要", "Course summary")}>
        <div>
          <span>{t("固定上課日", "Class day")}</span>
          <strong>{weekdayLabel(course.dayOfWeek, locale)}</strong>
        </div>
        <div>
          <span>{t("上課時間", "Class time")}</span>
          <strong className="tabular">
            {course.startTime}–{course.endTime}
          </strong>
        </div>
        <div>
          <span>{t("學生人數", "Students")}</span>
          <strong>
            {t(`${course.enrollments.length} 人`, `${course.enrollments.length} students`)}
          </strong>
        </div>
        <div>
          <span>{t("歷史點名", "Past roll calls")}</span>
          <strong>{t(`${course.sessions.length} 次`, `${course.sessions.length} times`)}</strong>
        </div>
        <div>
          <span>{t("目前狀態", "Current status")}</span>
          <strong className={activeSession ? "text-success" : ""}>
            {readonly
              ? t("已封存", "Archived")
              : activeSession
                ? t("點名進行中", "Roll call in progress")
                : t("可開啟點名", "Ready for roll call")}
          </strong>
        </div>
      </section>

      {!readonly && permissions.session_open && (
        <div className="workflow-block">
          <div className="workflow-label">
            <span>1</span>
            <div>
              <strong>{t("開始本次點名", "Start this roll call")}</strong>
              <p>
                {t(
                  "確認官方開始時間與有效秒數後，系統會建立動態 QR Code。",
                  "After you confirm the official start time and validity seconds, the system creates a rotating QR code."
                )}
              </p>
            </div>
          </div>
          <OpenSessionForm
            courseId={course.id}
            defaultStartTime={course.startTime}
            activeSessionId={activeSession?.id}
          />
        </div>
      )}

      <section className="panel data-panel roster-section">
        <div className="panel-header">
          <div>
            <p className="section-kicker">
              {readonly ? t("課程資料", "Course data") : t("步驟 2", "Step 2")}
            </p>
            <h2>{t("學生名單", "Student roster")}</h2>
            <p>
              {readonly
                ? t("封存課程名單僅供查閱。", "The roster of an archived course is read-only.")
                : t(
                    "點名前確認學生都已加入，並由管理員完成 Google Email 綁定。",
                    "Before the roll call, make sure every student is added and their Google email is linked by an administrator."
                  )}
            </p>
          </div>
          <span className="count-badge">
            {t(`${course.enrollments.length} 位學生`, `${course.enrollments.length} students`)}
          </span>
        </div>
        <CourseStudentTable
          courseId={course.id}
          readonly={readonly || !permissions.student_update}
          archived={readonly}
          canDeleteData={permissions.student_delete}
          students={course.enrollments.map((item) => ({
            id: item.student.id,
            studentCode: item.student.studentCode,
            name: item.student.name,
            googleEmail: item.student.googleEmail,
            adminOnly: adminOnlyIds.has(item.student.id)
          }))}
        />
      </section>

      {!readonly && permissions.student_create && (
        <div className="roster-tools-grid">
          <StudentManager courseId={course.id} />
          <ExistingStudentPicker courseId={course.id} />
          <StudentImportDialog courseId={course.id} />
        </div>
      )}

      <section className="panel data-panel">
        <div className="panel-header">
          <div>
            <p className="section-kicker">{t("追蹤紀錄", "History")}</p>
            <h2>{t("歷史點名", "Past roll calls")}</h2>
            <p>
              {t(
                "每次點名均可重新進入查看明細；已作廢紀錄不會計入統計。",
                "Open any roll call to see its details. Voided roll calls are excluded from statistics."
              )}
            </p>
          </div>
          <span className="count-badge">
            {t(`${sessionsWithOrder.length} 次`, `${sessionsWithOrder.length} times`)}
          </span>
        </div>
        {sessionsWithOrder.length === 0 ? (
          <div className="empty-state compact">
            <h2>{t("尚無點名紀錄", "No roll calls yet")}</h2>
            <p>
              {t(
                "開啟第一次點名後，紀錄會出現在這裡。",
                "Records appear here after you start the first roll call."
              )}
            </p>
          </div>
        ) : (
          <DataTable
            rows={sessionsWithOrder}
            columns={[
              {
                key: "id",
                header: t("點名", "Roll call"),
                render: (row) => (
                  <Link href={`/sessions/${row.id}`}>
                    {t(`第 ${row.order} 次點名`, `Roll call #${row.order}`)}
                  </Link>
                )
              },
              {
                key: "status",
                header: t("狀態", "Status"),
                render: (row) => (
                  <span className={`badge ${row.status}`}>
                    {sessionStatusLabel(row.status, locale)}
                  </span>
                )
              },
              {
                key: "createdAt",
                header: t("建立時間", "Created at"),
                render: (row) => formatDateTimeForLocale(row.createdAt, locale)
              }
            ]}
          />
        )}
      </section>

      {!readonly && permissions.course_update && (
        <CourseForm
          course={{
            id: course.id,
            name: course.name,
            dayOfWeek: course.dayOfWeek,
            startTime: course.startTime,
            endTime: course.endTime,
            lateThresholdMinutes: course.lateThresholdMinutes
          }}
        />
      )}
    </main>
  )
}
