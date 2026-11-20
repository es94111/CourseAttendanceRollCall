"use client"

import { useRouter } from "next/navigation"
import { useState, useTransition } from "react"
import { Dialog } from "@/components/shared/Dialog"
import { usePreferences } from "@/components/shared/PreferencesProvider"

export function RemoveStudentFromCourseButton({
  courseId,
  studentId
}: {
  courseId: string
  studentId: string
}) {
  const router = useRouter()
  const { t, apiErrorMessage } = usePreferences()
  const [error, setError] = useState("")
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [isPending, startTransition] = useTransition()

  async function onClick() {
    setError("")
    const response = await fetch(`/api/courses/${courseId}/students/${studentId}`, {
      method: "DELETE"
    })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) {
      setError(apiErrorMessage(body, "移除學生失敗", "Failed to remove the student"))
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
        {isPending ? t("移除中", "Removing") : t("移出課程", "Remove from course")}
      </button>
      {error && <span style={{ color: "var(--color-error-text)", marginLeft: 8 }}>{error}</span>}
      <Dialog
        title={t("移出課程", "Remove from course")}
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
      >
        <p>
          {t(
            "確定要將此學生從課程移除？既有點名紀錄會保留。",
            "Remove this student from the course? Existing attendance records are kept."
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
            {t("確認移除", "Remove")}
          </button>
        </div>
      </Dialog>
    </span>
  )
}
