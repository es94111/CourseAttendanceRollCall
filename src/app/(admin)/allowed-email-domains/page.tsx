import { redirect } from "next/navigation"
import { AllowedEmailDomainsManager } from "@/components/admin/AllowedEmailDomainsManager"
import { PageHeader } from "@/components/shared/PageHeader"
import { auth } from "@/lib/auth"
import { getPreferences } from "@/lib/i18n-server"
import { prisma } from "@/lib/prisma"

export default async function AllowedEmailDomainsPage() {
  const { t } = await getPreferences()
  const session = await auth()
  if (session?.user?.role !== "admin") redirect("/dashboard")
  const domains = await prisma.allowedEmailDomain.findMany({ orderBy: { domain: "asc" } })

  return (
    <main className="shell">
      <PageHeader
        eyebrow={t("系統管理", "System")}
        title={t("Google 登入網域", "Google sign-in domains")}
        description={t(
          "限制只有指定 Email 網域的 Google 帳號可以登入系統。",
          "Allow only Google accounts from specific email domains to sign in."
        )}
      />
      <AllowedEmailDomainsManager
        initialDomains={domains.map(({ domain, note }) => ({ domain, note }))}
        currentUserEmail={session?.user?.email ?? null}
      />
    </main>
  )
}
