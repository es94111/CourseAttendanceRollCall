import Link from "next/link"
import { notFound } from "next/navigation"
import { AttendanceTable } from "@/components/admin/AttendanceTable"
import { QRCodeDisplay } from "@/components/admin/QRCodeDisplay"
import { RagicSessionPanel } from "@/components/admin/RagicSessionPanel"
import { SessionControls } from "@/components/admin/SessionControls"
import { PageHeader } from "@/components/shared/PageHeader"
import { auth } from "@/lib/auth"
import { formatDateTimeForLocale } from "@/lib/i18n"
import { getPreferences } from "@/lib/i18n-server"
import { canAccessCourse, loadStaffPermissionContext } from "@/lib/permissions"
import { prisma } from "@/lib/prisma"
import { isCheckedInAttendanceStatus, sessionStatusLabel } from "@/lib/status-label"

export default async function SessionPage(props: any) {
  const params = await props.params
  const { locale, t } = await getPreferences()
  const session = await prisma.attendanceSession.findUnique({
    where: { id: params.id },
    include: {
      course: { include: { enrollments: { include: { student: true } } } },
      records: { include: { student: true } }
    }
  })
  if (!session) notFound()
  const authSession = await auth()
  const staff = authSession?.user
    ? await loadStaffPermissionContext(authSession.user.id, authSession.user.role)
    : null
  if (!staff || !canAccessCourse(staff.restrictedCourseIds, session.courseId)) notFound()
  const permissions = staff.permissions
  const isAdmin = authSession?.user?.role === "admin"
  const sessionOrder = await prisma.attendanceSession.count({
    where: {
      courseId: session.courseId,
      createdAt: { lte: session.createdAt }
    }
  })
  const students = session.course.enrollments.map(({ student }) => ({
    id: student.id,
    studentCode: student.studentCode,
    name: student.name
  }))
  const records = session.records.map((record) => ({
    id: record.id,
    studentId: record.studentId,
    status: record.status,
    attendedAt: isCheckedInAttendanceStatus(record.status)
      ? (record.attendedAt?.toISOString() ?? null)
      : null,
    ipAddress: record.ipAddress,
    ipCountry: record.ipCountry,
    ipCountryName: record.ipCountryName,
    userAgent: record.userAgent
  }))
  const initialCounts = {
    onTimeCount: session.records.filter((record) => record.status === "on_time").length,
    lateCount: session.records.filter((record) => record.status === "late").length,
    totalCount: session.records.length,
    enrolledCount: students.length
  }
  return (
    <main className="shell">
      <PageHeader
        eyebrow={t("即時點名", "Live roll call")}
        title={t(
          `${session.course.name} · 第 ${sessionOrder} 次`,
          `${session.course.name} · Roll call #${sessionOrder}`
        )}
        description={t(
          `官方開始時間 ${formatDateTimeForLocale(session.officialStartTime, locale)}`,
          `Official start time ${formatDateTimeForLocale(session.officialStartTime, locale)}`
        )}
        backHref={`/courses/${session.courseId}`}
        backLabel={t("返回課程", "Back to course")}
      >
        <span className={`badge ${session.status}`}>
          {session.status === "active" && <span className="dot" aria-hidden />}
          {sessionStatusLabel(session.status, locale)}
        </span>
        <Link
          className="btn secondary"
          href={`/sessions/${session.id}/display`}
          target="_blank"
          rel="noopener noreferrer"
        >
          {t("開啟投影模式 ↗", "Open projector view ↗")}
        </Link>
      </PageHeader>

      <div className="session-workspace-grid">
        {permissions.session_open ? (
          <QRCodeDisplay sessionId={session.id} initialStatus={session.status} />
        ) : (
          <section className="panel">
            <h2>{t("QR Code", "QR code")}</h2>
            <p className="text-muted">
              {t(
                "你沒有開啟點名的權限，無法取得 QR Code。",
                "You do not have permission to open roll calls, so the QR code is unavailable."
              )}
            </p>
          </section>
        )}
        <SessionControls
          sessionId={session.id}
          initialStatus={session.status}
          initialCounts={initialCounts}
          initialQrCodeValiditySeconds={session.qrCodeValiditySeconds}
          sessionOpenedAt={session.createdAt.toISOString()}
          autoExpireMinutes={session.autoExpireMinutes}
          canClose={permissions.session_close}
          canReopen={permissions.session_open}
          canVoid={permissions.session_delete}
          canUpdateSettings={permissions.session_update}
        />
      </div>
      {isAdmin && <RagicSessionPanel sessionId={session.id} sessionStatus={session.status} />}
      <section className="panel data-panel">
        <div className="panel-header">
          <div>
            <h2>{t("學生點名記錄", "Student attendance")}</h2>
            <p>
              {t(
                "資料會即時更新；需要補登、請假或修正狀態時，請從每列右側操作。",
                "Data updates live. Use the actions on the right of each row to add a record, add leave or correct a status."
              )}
            </p>
          </div>
          <span className="count-badge">
            {t(`${students.length} 位學生`, `${students.length} students`)}
          </span>
        </div>
        <AttendanceTable
          sessionId={session.id}
          records={records}
          students={students}
          isSessionActive={session.status === "active"}
          canOverride={permissions.attendance_override}
        />
      </section>
    </main>
  )
}
