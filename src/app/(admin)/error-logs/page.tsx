import { redirect } from "next/navigation"
import { ErrorLogsClient } from "@/components/admin/ErrorLogsClient"
import { PageHeader } from "@/components/shared/PageHeader"
import { auth } from "@/lib/auth"
import { serializeErrorLogs } from "@/lib/error-log-display"
import { getPreferences } from "@/lib/i18n-server"
import { prisma } from "@/lib/prisma"
export default async function ErrorLogsPage() {
  const adminSession = await auth()
  if (adminSession?.user?.role !== "admin") redirect("/dashboard")

  const { t } = await getPreferences()
  const [logs, total] = await Promise.all([
    prisma.errorEvent.findMany({ orderBy: { createdAt: "desc" }, take: 50 }),
    prisma.errorEvent.count()
  ])
  return (
    <main className="shell">
      <PageHeader
        eyebrow={t("系統管理", "System")}
        title={t("錯誤紀錄", "Error logs")}
        description={t(
          "查看學生與系統端實際發生的錯誤代碼、原因與情境，協助排查點名失敗問題。",
          "Review the error codes, causes and context of real student and system errors to troubleshoot failed check-ins."
        )}
      />
      <ErrorLogsClient initialTotal={total} initialLogs={await serializeErrorLogs(logs)} />
    </main>
  )
}
