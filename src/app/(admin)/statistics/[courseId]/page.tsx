import { StatisticsPanel } from "@/components/admin/StatisticsPanel"
import { PageHeader } from "@/components/shared/PageHeader"
import { calculateStats } from "@/lib/attendance-stats"
import { getPreferences } from "@/lib/i18n-server"
import { prisma } from "@/lib/prisma"

export default async function StatisticsPage(props: any) {
  const params = await props.params
  const { t } = await getPreferences()
  const course = await prisma.course.findUnique({
    where: { id: params.courseId },
    include: {
      sessions: true,
      enrollments: { include: { student: { include: { records: true } } } }
    }
  })
  const rows =
    course?.enrollments.map(({ student }) => ({
      ...student,
      ...(calculateStats(course.sessions, student.records).get(student.id) ?? {
        onTimeCount: 0,
        lateCount: 0,
        leaveCount: 0,
        absentCount: course.sessions.length,
        attendanceRate: 0
      })
    })) ?? []
  const validSessionCount =
    course?.sessions.filter((session) => session.status !== "voided").length ?? 0
  const courseName = course?.name ?? t("課程", "Course")
  return (
    <main className="shell">
      <PageHeader
        eyebrow={t("課程分析", "Course analytics")}
        title={t(`${courseName} 出席統計`, `${courseName} attendance statistics`)}
        description={t(
          `彙整 ${validSessionCount} 次有效點名，快速找出遲到與缺席情況。`,
          `Summarizes ${validSessionCount} valid roll calls to quickly spot late arrivals and absences.`
        )}
        backHref={course ? `/courses/${course.id}` : "/courses"}
        backLabel={t("返回課程", "Back to course")}
      />
      <StatisticsPanel
        courseId={params.courseId}
        initialRows={rows.map((row) => ({
          studentId: row.id,
          studentCode: row.studentCode,
          name: row.name,
          onTimeCount: row.onTimeCount,
          lateCount: row.lateCount,
          leaveCount: row.leaveCount,
          absentCount: row.absentCount,
          attendanceRate: row.attendanceRate
        }))}
        initialTotalSessions={validSessionCount}
        hasActiveSession={course?.sessions.some((session) => session.status === "active") ?? false}
      />
    </main>
  )
}
