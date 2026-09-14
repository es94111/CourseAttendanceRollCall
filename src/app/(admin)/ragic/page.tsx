import { RagicDashboard } from "@/components/admin/RagicDashboard"
import { PageHeader } from "@/components/shared/PageHeader"

export default function RagicPage() {
  return (
    <main className="shell">
      <PageHeader
        eyebrow="系統管理"
        title="Ragic 同步"
        description="查看出缺席同步狀態，測試連線並重新處理失敗的同步工作。"
      />
      <RagicDashboard />
    </main>
  )
}
