import { headers } from "next/headers"
import { notFound, redirect } from "next/navigation"
import { QRCodeDisplay } from "@/components/admin/QRCodeDisplay"
import { PreferenceControls } from "@/components/shared/PreferenceControls"
import { auth } from "@/lib/auth"
import { checkConnectionAccess } from "@/lib/connection-access"
import { formatDateTimeForLocale } from "@/lib/i18n"
import { getPreferences } from "@/lib/i18n-server"
import { canAccessCourse, loadStaffPermissionContext } from "@/lib/permissions"
import { prisma } from "@/lib/prisma"
import { sessionStatusLabel } from "@/lib/status-label"

export default async function SessionDisplayPage(props: any) {
  const params = await props.params
  const sessionUser = await auth()
  if (sessionUser?.user?.role !== "admin" && sessionUser?.user?.role !== "user") redirect("/login")

  // This page streams live check-in tokens; keep it under the same
  // connection rules as the API that issues them.
  const requestHeaders = await headers()
  const access = await checkConnectionAccess(requestHeaders, "/sessions/display")
  if (!access.allowed) redirect("/login?error=connection-blocked")

  const session = await prisma.attendanceSession.findUnique({
    where: { id: params.id },
    include: { course: true }
  })
  if (!session) notFound()
  const staff = await loadStaffPermissionContext(sessionUser.user.id, sessionUser.user.role)
  if (!canAccessCourse(staff.restrictedCourseIds, session.courseId)) notFound()
  const { locale, t } = await getPreferences()

  return (
    <main className="display-page">
      <header className="display-header">
        <div>
          <p className="display-eyebrow">{t("課程點名 QR Code", "Roll-call QR code")}</p>
          <h1>{session.course.name}</h1>
          <p>{formatDateTimeForLocale(session.officialStartTime, locale)}</p>
        </div>
        <div className="display-actions">
          <PreferenceControls />
          <span className={`badge ${session.status}`}>
            {session.status === "active" && <span className="dot" aria-hidden />}
            {sessionStatusLabel(session.status, locale)}
          </span>
        </div>
      </header>

      <section className="display-qr-stage" aria-label={t("QRCode 展示區", "QR code display area")}>
        <QRCodeDisplay sessionId={session.id} initialStatus={session.status} />
      </section>
    </main>
  )
}
