"use client"

import { DataTable } from "@/components/shared/DataTable"
import { usePreferences } from "@/components/shared/PreferencesProvider"

export function AuditLogTable({ logs }: { logs: any[] }) {
  const { t } = usePreferences()
  return (
    <DataTable
      rows={logs}
      columns={[
        {
          key: "event",
          header: t("事件", "Event"),
          render: (row) => <span className="badge">{row.eventType}</span>
        },
        { key: "actor", header: t("操作者", "Actor"), render: (row) => row.actorEmail },
        {
          key: "target",
          header: t("目標", "Target"),
          render: (row) => JSON.stringify(row.target)
        },
        { key: "createdAt", header: t("時間", "Time"), render: (row) => row.createdAt }
      ]}
    />
  )
}
