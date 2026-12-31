import { headers } from "next/headers"
import Link from "next/link"
import { TodayRollCall } from "@/components/admin/TodayRollCall"
import { HandoffInbox } from "@/components/shared/HandoffInbox"
import { PageHeader } from "@/components/shared/PageHeader"
import { auth } from "@/lib/auth"
import { checkConnectionAccess } from "@/lib/connection-access"
import { formatDateTimeForLocale } from "@/lib/i18n"
import { getPreferences } from "@/lib/i18n-server"
import { loadStaffPermissionContext } from "@/lib/permissions"
import { prisma } from "@/lib/prisma"
import { expireOverdueSessions } from "@/lib/session-expiry"
import { visibleStudentWhere } from "@/lib/student-scope"

export default async function DashboardPage() {
  const { locale, t } = await getPreferences()
  const session = await auth()
  const staff = session?.user
    ? await loadStaffPermissionContext(session.user.id, session.user.role)
    : null
  if (!staff || !session?.user || !(session.user.role === "admin" || session.user.role === "user"))
    return null
  if (!(await checkConnectionAccess(await headers(), "/(admin)")).allowed) return null
  if (staff.permissions.session_open) await expireOverdueSessions(staff.restrictedCourseIds)
  // 受限使用者只統計自己可存取的課程、點名與這些課程的學生。
  const courseScope = staff?.restrictedCourseIds ? { id: { in: staff.restrictedCourseIds } } : {}
  const sessionScope = staff?.restrictedCourseIds
    ? { courseId: { in: staff.restrictedCourseIds } }
    : {}
  const isAdmin = session?.user?.role === "admin"
  const [courseCount, activeSessions, activeSessionRows, studentCount, archivedCount, today] =
    await Promise.all([
      prisma.course.count({ where: { status: "active", ...courseScope } }),
      prisma.attendanceSession.count({ where: { status: "active", ...sessionScope } }),
      prisma.attendanceSession.findMany({
        where: { status: "active", ...sessionScope },
        include: {
          course: {
            include: {
              sessions: {
                select: { id: true },
                orderBy: { createdAt: "asc" }
              }
            }
          }
        },
        orderBy: { createdAt: "desc" },
        take: 8
      }),
      prisma.student.count({ where: visibleStudentWhere(staff ? staff.restrictedCourseIds : []) }),
      prisma.course.count({ where: { status: "archived", ...courseScope } }),
      staff?.permissions.session_open
        ? prisma.course.findMany({
            where: { status: "active", ...courseScope },
            orderBy: { createdAt: "desc" },
            select: {
              id: true,
              name: true,
              startTime: true,
              endTime: true,
              lateThresholdMinutes: true,
              _count: { select: { enrollments: true } },
              sessions: { where: { status: "active" }, select: { id: true }, take: 1 },
              handoff: {
                select: {
                  id: true,
                  sessionId: true,
                  expiresAt: true,
                  autoExpireMinutes: true,
                  recipient: { select: { email: true } },
                  issuer: { select: { role: true } }
                }
              }
            }
          })
        : []
    ])

  const stats: Array<{
    label: string
    value: number
    href: string
    accent?: boolean
  }> = [
    { label: t("進行中課程", "Active courses"), value: courseCount, href: "/courses" },
    {
      label: t("進行中點名", "Active roll calls"),
      value: activeSessions,
      href: "/courses",
      accent: true
    },
    { label: t("註冊學生", "Registered students"), value: studentCount, href: "/students" },
    {
      label: t("已封存課程", "Archived courses"),
      value: archivedCount,
      href: "/courses/archived"
    }
  ]

  return (
    <main className="shell">
      <PageHeader
        eyebrow={t("日常工作", "Daily work")}
        title={t("今日點名", "Today’s roll calls")}
        description={t(
          "遲到從正式上課時間起算，與點名開放多久無關。",
          "Lateness is based on the scheduled start, independent of the check-in window."
        )}
      >
        <Link className="btn secondary" href="/students">
          {t("管理學生", "Manage students")}
        </Link>
        <Link className="btn" href="/courses">
          {t("前往課程", "Go to courses")}
        </Link>
      </PageHeader>

      <HandoffInbox />
      {staff?.permissions.session_open && session?.user && (
        <TodayRollCall
          account={session.user.id}
          isAdmin={isAdmin}
          canEdit={staff.permissions.course_update}
          courses={today.map((c) => {
            const liveId = c.sessions[0]?.id ?? null
            const grant =
              isAdmin &&
              c.handoff &&
              c.handoff.issuer.role === "admin" &&
              c.handoff.expiresAt.getTime() > Date.now() &&
              c.handoff.sessionId === liveId
                ? {
                    id: c.handoff.id,
                    email: c.handoff.recipient.email,
                    minutes: c.handoff.autoExpireMinutes
                  }
                : null
            return {
              id: c.id,
              name: c.name,
              startTime: c.startTime,
              endTime: c.endTime,
              lateThresholdMinutes: c.lateThresholdMinutes,
              enrolled: c._count.enrollments,
              liveId,
              grant
            }
          })}
        />
      )}
      <section className="stat-grid">
        {stats.map((stat) => (
          <Link
            key={`${stat.href}-${stat.label}`}
            href={stat.href}
            className="stat-card group"
            style={{
              textDecoration: "none",
              transition: "transform 150ms cubic-bezier(0.16,1,0.3,1), box-shadow 150ms"
            }}
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              {stat.accent && activeSessions > 0 && (
                <span
                  aria-hidden
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: "50%",
                    background: "#16A34A",
                    animation: "pulse-dot 1.6s ease-in-out infinite"
                  }}
                />
              )}
              {stat.label}
            </span>
            <strong className="tabular">{stat.value}</strong>
          </Link>
        ))}
      </section>

      <section className="panel data-panel">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <h2>{t("進行中點名", "Active roll calls")}</h2>
            <p className="text-muted" style={{ marginTop: -6, marginBottom: 14 }}>
              {t("目前正在開放 QR Code 的課程", "Courses currently showing a QR code")}
            </p>
          </div>
          <Link className="btn secondary" href="/courses">
            {t("查看課程", "View courses")}
          </Link>
        </div>
        {activeSessionRows.length === 0 ? (
          <div className="empty-state compact">
            <span className="empty-icon" aria-hidden>
              ✓
            </span>
            <h2>{t("目前沒有進行中的點名", "No active roll calls")}</h2>
            <p>
              {t(
                "需要開始時，先前往課程並確認點名時間。",
                "When you are ready, open a course and confirm the roll-call time."
              )}
            </p>
            <Link className="btn" href="/courses">
              {t("選擇課程", "Choose a course")}
            </Link>
          </div>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>{t("課程", "Course")}</th>
                  <th>{t("第幾次點名", "Roll call #")}</th>
                  <th>{t("開放時間", "Opened at")}</th>
                  <th>{t("結束時間", "Closes at")}</th>
                  <th>{t("操作", "Actions")}</th>
                </tr>
              </thead>
              <tbody>
                {activeSessionRows.map((session) => {
                  const sessionOrder =
                    session.course.sessions.findIndex((item) => item.id === session.id) + 1
                  const closeAt = session.autoExpireMinutes
                    ? new Date(session.createdAt.getTime() + session.autoExpireMinutes * 60_000)
                    : null
                  return (
                    <tr key={session.id}>
                      <td>{session.course.name}</td>
                      <td>{t(`第 ${sessionOrder} 次點名`, `Roll call #${sessionOrder}`)}</td>
                      <td>{formatDateTimeForLocale(session.createdAt, locale)}</td>
                      <td>
                        {closeAt
                          ? formatDateTimeForLocale(closeAt, locale)
                          : t("未設定", "Not set")}
                      </td>
                      <td>
                        <Link className="btn secondary" href={`/sessions/${session.id}`}>
                          {t("進入點名", "Open roll call")}
                        </Link>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel">
        <h2>{t("快速操作", "Quick actions")}</h2>
        <p className="text-muted" style={{ marginBottom: 14 }}>
          {t("常用功能入口", "Shortcuts to common tasks")}
        </p>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <QuickLink
            href="/courses"
            title={t("新增課程", "Add a course")}
            desc={t("建立課程並指派老師", "Create a course and assign teachers")}
            icon={<path d="M12 5v14M5 12h14" />}
          />
          <QuickLink
            href="/students"
            title={t("匯入學生", "Import students")}
            desc={t("批次新增學生名冊", "Add students to the roster in bulk")}
            icon={
              <>
                <path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                <circle cx="8.5" cy="7" r="4" />
                <path d="M20 8v6" />
                <path d="M17 11h6" />
              </>
            }
          />
          <QuickLink
            href="/audit-logs"
            title={t("檢視稽核", "Review audits")}
            desc={t("追蹤系統操作紀錄", "Track system activity")}
            icon={
              <>
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <path d="M14 2v6h6" />
                <path d="M9 13h6" />
                <path d="M9 17h6" />
              </>
            }
          />
        </div>
      </section>
    </main>
  )
}

function QuickLink({
  href,
  title,
  desc,
  icon
}: {
  href: string
  title: string
  desc: string
  icon: React.ReactNode
}) {
  return (
    <Link
      href={href}
      className="flex items-start gap-3 p-4 rounded-xl border border-primary-100 bg-primary-50/30 hover:bg-primary-50 hover:border-primary-300 transition-colors"
      style={{ textDecoration: "none" }}
    >
      <span
        className="inline-grid place-items-center w-9 h-9 rounded-lg bg-(--color-surface) text-primary-700 border border-primary-200 shrink-0"
        aria-hidden
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          {icon}
        </svg>
      </span>
      <span className="min-w-0">
        <strong className="block text-primary-900 mb-0.5">{title}</strong>
        <span className="text-muted text-sm">{desc}</span>
      </span>
    </Link>
  )
}
