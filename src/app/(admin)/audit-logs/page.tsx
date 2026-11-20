import { AuditLogsClient } from "@/components/admin/AuditLogsClient"
import { PageHeader } from "@/components/shared/PageHeader"
import { serializeAuditLogs } from "@/lib/audit-log-display"
import { getPreferences } from "@/lib/i18n-server"
import { prisma } from "@/lib/prisma"

export default async function AuditLogsPage() {
  const { t } = await getPreferences()
  const [logs, total] = await Promise.all([
    prisma.auditLog.findMany({ orderBy: { createdAt: "desc" }, take: 50 }),
    prisma.auditLog.count()
  ])
  return (
    <main className="shell">
      <PageHeader
        eyebrow={t("系統管理", "System")}
        title={t("稽核日誌", "Audit logs")}
        description={t(
          "追蹤管理操作與重要狀態變更，供問題調查與安全稽核使用。",
          "Track admin actions and important state changes for troubleshooting and security audits."
        )}
      />
      <AuditLogsClient initialTotal={total} initialLogs={await serializeAuditLogs(logs)} />
    </main>
  )
}
