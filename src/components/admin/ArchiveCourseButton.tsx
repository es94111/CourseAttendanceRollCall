"use client"

import { useRouter } from "next/navigation"
import { useState, useTransition } from "react"
import { Dialog } from "@/components/shared/Dialog"
import { usePreferences } from "@/components/shared/PreferencesProvider"

export function ArchiveCourseButton({
  courseId,
  redirectTo
}: {
  courseId: string
  redirectTo?: string
}) {
  const router = useRouter()
  const { t, apiErrorMessage } = usePreferences()
  const [error, setError] = useState("")
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [isPending, startTransition] = useTransition()

  async function archiveCourse() {
    setError("")
    setIsSaving(true)
    try {
      const response = await fetch(`/api/courses/${courseId}`, { method: "DELETE" })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) {
        setError(apiErrorMessage(body, "封存課程失敗", "Failed to archive the course"))
        return
      }
      startTransition(() => {
        setConfirmOpen(false)
        if (redirectTo) router.push(redirectTo)
        else router.refresh()
      })
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <span>
      <button
        className="btn secondary"
        type="button"
        disabled={isSaving || isPending}
        onClick={() => setConfirmOpen(true)}
      >
        {isSaving || isPending ? t("封存中", "Archiving") : t("封存課程", "Archive course")}
      </button>
      {error && <span style={{ color: "var(--color-error-text)", marginLeft: 8 }}>{error}</span>}
      <Dialog
        title={t("封存課程", "Archive course")}
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
      >
        <p>
          {t(
            "封存後課程會變成唯讀，不能再開啟新的點名。確定要封存此課程？",
            "An archived course becomes read-only and cannot start new roll calls. Archive this course?"
          )}
        </p>
        <div className="toolbar dialog-actions">
          <button
            className="btn secondary"
            type="button"
            disabled={isSaving || isPending}
            onClick={() => setConfirmOpen(false)}
          >
            {t("取消", "Cancel")}
          </button>
          <button
            className="btn"
            type="button"
            disabled={isSaving || isPending}
            onClick={archiveCourse}
          >
            {t("確認封存", "Archive")}
          </button>
        </div>
      </Dialog>
    </span>
  )
}
