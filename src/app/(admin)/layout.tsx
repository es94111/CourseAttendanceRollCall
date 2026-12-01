import { headers } from "next/headers"
import { redirect } from "next/navigation"
import { AdminNavigation } from "@/components/shared/AdminNavigation"
import { auth } from "@/lib/auth"
import { checkConnectionAccess } from "@/lib/connection-access"
import { getPreferences } from "@/lib/i18n-server"

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await auth()
  // 後台僅開放給工作人員（admin／user）；student 只能使用學生專區與點名頁。
  // 細粒度權限與課程存取限制由各頁面與 API 依有效權限再檢查，layout 只擋角色。
  if (session?.user?.role !== "admin" && session?.user?.role !== "user") redirect("/login")

  // API routes enforce connection rules via requireUser/requireAdmin; SSR pages
  // must enforce them too, otherwise blocked sources can still read PII that
  // server-rendered admin pages embed in their HTML.
  const requestHeaders = await headers()
  const access = await checkConnectionAccess(requestHeaders, "/(admin)")
  if (!access.allowed) redirect("/login?error=connection-blocked")

  const { t } = await getPreferences()
  const isAdmin = session.user.role === "admin"
  const displayName = session.user.name ?? session.user.email ?? t("管理員", "Administrator")

  return (
    <div className="admin-frame">
      <AdminNavigation
        displayName={displayName}
        email={session.user.email ?? null}
        isAdmin={isAdmin}
      />
      <div className="admin-content">{children}</div>
    </div>
  )
}
