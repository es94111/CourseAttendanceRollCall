"use client"

import { useRouter } from "next/navigation"
import { useState, useTransition } from "react"
import { Dialog } from "@/components/shared/Dialog"
import { usePreferences } from "@/components/shared/PreferencesProvider"

export function DeleteStudentDataButton({ studentId }: { studentId: string }) {
  const router = useRouter()
  const { t, apiErrorMessage } = usePreferences()
  const [error, setError] = useState("")
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [isPending, startTransition] = useTransition()

  async function onClick() {
    setError("")

    const response = await fetch(`/api/students/${studentId}/data?confirmed=true`, {
      method: "DELETE"
    })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) {
      setError(apiErrorMessage(body, "刪除個資失敗", "Failed to delete the personal data"))
      return
    }
    setConfirmOpen(false)
    startTransition(() => router.refresh())
  }

  return (
    <span>
      <button
        className="btn secondary"
        type="button"
        disabled={isPending}
        onClick={() => setConfirmOpen(true)}
      >
        {isPending ? t("刪除中", "Deleting") : t("刪除個資", "Delete personal data")}
      </button>
      {error && <span style={{ color: "var(--color-error-text)", marginLeft: 8 }}>{error}</span>}
      <Dialog
        title={t("刪除個人資料", "Delete personal data")}
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
      >
        <p>
          {t(
            "此操作會匿名化學生姓名與登入資料，並清除點名 IP 與裝置資訊。",
            "This anonymizes the student's name and sign-in details and clears check-in IP and device information."
          )}
        </p>
        <div className="toolbar dialog-actions">
          <button
            className="btn secondary"
            type="button"
            disabled={isPending}
            onClick={() => setConfirmOpen(false)}
          >
            {t("取消", "Cancel")}
          </button>
          <button className="btn" type="button" disabled={isPending} onClick={onClick}>
            {t("確認刪除", "Delete")}
          </button>
        </div>
      </Dialog>
    </span>
  )
}
