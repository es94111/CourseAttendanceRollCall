import { redirect } from "next/navigation"
import { ConnectionAccessManager } from "@/components/admin/ConnectionAccessManager"
import { PageHeader } from "@/components/shared/PageHeader"
import { auth } from "@/lib/auth"
import { getPreferences } from "@/lib/i18n-server"
import { prisma } from "@/lib/prisma"
import { getIpShareLimit } from "@/lib/system-settings"
export default async function ConnectionAccessPage() {
  const adminSession = await auth()
  if (adminSession?.user?.role !== "admin") redirect("/dashboard")

  const { t } = await getPreferences()
  const [rules, ipShareLimit] = await Promise.all([
    prisma.connectionAccessRule.findMany({
      orderBy: [{ action: "asc" }, { targetType: "asc" }, { value: "asc" }]
    }),
    getIpShareLimit()
  ])
  return (
    <main className="shell">
      <PageHeader
        eyebrow={t("系統管理", "System")}
        title={t("連線限制", "Connection rules")}
        description={t(
          "管理學生點名時允許或封鎖的來源國家、IP 與 ASN。",
          "Manage which countries, IPs and ASNs are allowed or blocked for student check-in."
        )}
      />
      <ConnectionAccessManager
        initialRules={rules.map((rule) => ({
          id: rule.id,
          action: rule.action as "allow" | "block",
          targetType: rule.targetType as "country" | "ip" | "asn",
          value: rule.value,
          note: rule.note,
          enabled: rule.enabled
        }))}
        initialIpShareLimit={ipShareLimit}
      />
    </main>
  )
}
