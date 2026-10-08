import { ErrorLogsClient } from "@/components/admin/ErrorLogsClient"
import { PageHeader } from "@/components/shared/PageHeader"
import { serializeErrorLogs } from "@/lib/error-log-display"
import { prisma } from "@/lib/prisma"

export default async function ErrorLogsPage() {
  const [logs, total] = await Promise.all([
    prisma.errorEvent.findMany({ orderBy: { createdAt: "desc" }, take: 50 }),
    prisma.errorEvent.count()
  ])
  return (
    <main className="shell">
      <PageHeader
        eyebrow="系統管理"
        title="錯誤紀錄"
        description="查看學生與系統端實際發生的錯誤代碼、原因與情境，協助排查點名失敗問題。"
      />
      <ErrorLogsClient initialTotal={total} initialLogs={await serializeErrorLogs(logs)} />
    </main>
  )
}
