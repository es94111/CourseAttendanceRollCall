"use client"

import { useRouter } from "next/navigation"
import { useState, useTransition } from "react"
import { Dialog } from "@/components/shared/Dialog"
import { usePreferences } from "@/components/shared/PreferencesProvider"

export function DeleteArchivedCourseButton({
  courseId,
  courseName
}: {
  courseId: string
  courseName: string
}) {
  const router = useRouter()
  const { t, apiErrorMessage } = usePreferences()
  const [error, setError] = useState("")
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)
  const [isPending, startTransition] = useTransition()

  async function deleteCourse() {
    setError("")
    setIsDeleting(true)
    try {
      const response = await fetch(`/api/courses/${courseId}?permanent=true`, { method: "DELETE" })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) {
        setError(apiErrorMessage(body, "刪除課程失敗", "Failed to delete the course"))
        return
      }
      setConfirmOpen(false)
      startTransition(() => router.refresh())
    } finally {
      setIsDeleting(false)
    }
  }

  return (
    <span>
      <button
        className="btn danger"
        type="button"
        disabled={isDeleting || isPending}
        onClick={() => setConfirmOpen(true)}
      >
        {isDeleting || isPending ? t("刪除中", "Deleting") : t("刪除課程", "Delete course")}
      </button>
      {error && <span style={{ color: "var(--color-error-text)", marginLeft: 8 }}>{error}</span>}
      <Dialog
        title={t("刪除封存課程", "Delete archived course")}
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
      >
        <p>
          {t(
            `確定要永久刪除「${courseName}」？此操作會刪除課程、點名 Session、點名紀錄、請假紀錄與選課關聯，無法復原。`,
            `Permanently delete “${courseName}”? This deletes the course, its roll-call sessions, attendance records, leave records and enrollments. This cannot be undone.`
          )}
        </p>
        <div className="toolbar dialog-actions">
          <button
            className="btn secondary"
            type="button"
            disabled={isDeleting || isPending}
            onClick={() => setConfirmOpen(false)}
          >
            {t("取消", "Cancel")}
          </button>
          <button
            className="btn danger"
            type="button"
            disabled={isDeleting || isPending}
            onClick={deleteCourse}
          >
            {t("確認刪除", "Delete")}
          </button>
        </div>
      </Dialog>
    </span>
  )
}
