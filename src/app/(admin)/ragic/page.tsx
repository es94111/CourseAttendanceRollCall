import { redirect } from "next/navigation"
import { RagicDashboard } from "@/components/admin/RagicDashboard"
import { PageHeader } from "@/components/shared/PageHeader"
import { auth } from "@/lib/auth"
import { getPreferences } from "@/lib/i18n-server"
export default async function RagicPage() {
  const adminSession = await auth()
  if (adminSession?.user?.role !== "admin") redirect("/dashboard")

  const { t } = await getPreferences()
  return (
    <main className="shell">
      <PageHeader
        eyebrow={t("系統管理", "System")}
        title={t("Ragic 同步", "Ragic sync")}
        description={t(
          "查看出缺席同步狀態，測試連線並重新處理失敗的同步工作。",
          "Check attendance sync status, test the connection and reprocess failed sync jobs."
        )}
      />
      <RagicDashboard />
    </main>
  )
}
