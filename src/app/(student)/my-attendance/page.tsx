import Link from "next/link"
import { HandoffInbox } from "@/components/shared/HandoffInbox"
import { PageHeader } from "@/components/shared/PageHeader"
import { MyAttendanceTable } from "@/components/student/MyAttendanceTable"
import { calculateStats } from "@/lib/attendance-stats"
import { auth } from "@/lib/auth"
import { formatDateTimeForLocale } from "@/lib/i18n"
import { getPreferences } from "@/lib/i18n-server"
import { prisma } from "@/lib/prisma"
import { isCheckedInAttendanceStatus } from "@/lib/status-label"
import { resolveBoundStudentId } from "@/lib/student-area"

export default async function MyAttendancePage() {
  const session = await auth()
  const { locale, t } = await getPreferences()
  // 身分一律以綁定解析（與簽到、歷史紀錄頁共用 src/lib/student-area.ts）：
  // 先以 googleEmail 對應、再以 userId 對應；只讀取綁定學生本人的資料。
  const studentId = await resolveBoundStudentId({
    userId: session?.user.id,
    email: session?.user.email
  })
  const student = studentId
    ? await prisma.student.findUnique({
        where: { id: studentId },
        include: {
          records: true,
          enrollments: { include: { course: { include: { sessions: true } } } }
        }
      })
    : null
  const rows =
    student?.enrollments.map(({ course }) => {
      const stats = calculateStats(course.sessions, student.records).get(student.id)
      return {
        courseId: course.id,
        courseName: course.name,
        onTimeCount: stats?.onTimeCount ?? 0,
        lateCount: stats?.lateCount ?? 0,
        leaveCount: stats?.leaveCount ?? 0,
        absentCount: stats?.absentCount ?? course.sessions.length,
        attendanceRate: stats?.attendanceRate ?? 0,
        details: [...course.sessions]
          .sort((a, b) => b.officialStartTime.getTime() - a.officialStartTime.getTime())
          .map((attendanceSession) => {
            const record = student.records.find((item) => item.sessionId === attendanceSession.id)
            return {
              sessionId: attendanceSession.id,
              date: formatDateTimeForLocale(attendanceSession.officialStartTime, locale) ?? "-",
              status: record?.status ?? "absent",
              attendedAt: isCheckedInAttendanceStatus(record?.status)
                ? formatDateTimeForLocale(record?.attendedAt, locale)
                : null
            }
          })
      }
    }) ?? []
  return (
    <main className="shell">
      <PageHeader
        eyebrow={t("學生專區", "Student area")}
        title={t("我的出席記錄", "My attendance")}
        description={t(
          "查看各課程的出席率、遲到與缺席明細；若紀錄有誤，請聯絡課程管理員。",
          "See attendance rates and late or absent details for each course. If a record is wrong, contact the course administrator."
        )}
      />
      <HandoffInbox />
      {student && (
        <p style={{ margin: "0 0 16px" }}>
          <Link href="/history" className="btn secondary">
            {t("查看歷史點名紀錄", "View attendance history")}
          </Link>
        </p>
      )}
      {rows.length === 0 ? (
        <div className="empty-state">
          <span className="empty-icon" aria-hidden>
            ○
          </span>
          <h2>{t("尚未加入任何課程", "You are not enrolled in any courses yet")}</h2>
          <p>
            {t(
              "管理員將你加入課程後，出席紀錄會顯示在這裡。",
              "Your attendance records will appear here after an administrator adds you to a course."
            )}
          </p>
        </div>
      ) : (
        <MyAttendanceTable rows={rows} />
      )}
    </main>
  )
}
