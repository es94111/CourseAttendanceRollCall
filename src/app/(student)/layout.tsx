import { headers } from "next/headers"
import Link from "next/link"
import { redirect } from "next/navigation"
import { PreferenceControls } from "@/components/shared/PreferenceControls"
import { SecureSignOutButton } from "@/components/shared/SecureSignOutButton"
import { auth } from "@/lib/auth"
import { checkConnectionAccess } from "@/lib/connection-access"
import { getPreferences } from "@/lib/i18n-server"
import { canEnterStudentArea } from "@/lib/student-area"

export default async function StudentLayout({ children }: { children: React.ReactNode }) {
  const session = await auth()
  // 入口身分與簽到一致：role 為 student，或帳號已綁定學生紀錄（不限
  // role）即可進入；專區內資料仍只以綁定學生本人為範圍。未登入或兩者
  // 皆不符合者導回登入頁（與舊行為相同）。
  if (!session?.user || !(await canEnterStudentArea(session))) redirect("/login")

  // Keep SSR pages under the same connection rules as the API routes.
  const requestHeaders = await headers()
  const access = await checkConnectionAccess(requestHeaders, "/(student)")
  if (!access.allowed) redirect("/login?error=connection-blocked")

  const { t } = await getPreferences()
  const displayName =
    session.user.role === "admin"
      ? t("授課者", "Instructor")
      : (session.user.name ?? session.user.email ?? t("同學", "Student"))

  return (
    <div className="student-frame">
      <header className="app-header student-app-header">
        <nav className="nav" aria-label={t("學生導覽", "Student navigation")}>
          <Link href="/my-attendance" className="brand">
            <span className="brand-mark" aria-hidden>
              ✓
            </span>
            <span>
              <strong>{t("課程點名", "Roll Call")}</strong>
              <small>{t("學生專區", "Student area")}</small>
            </span>
          </Link>
          <div className="student-account">
            <span>
              <strong>{displayName}</strong>
              <small>{t("已登入", "Signed in")}</small>
            </span>
            <PreferenceControls />
            <SecureSignOutButton
              label={t("登出", "Sign out")}
              style={{ minHeight: 36, padding: "0 12px", fontSize: "0.875rem" }}
            />
          </div>
        </nav>
      </header>
      {children}
    </div>
  )
}
