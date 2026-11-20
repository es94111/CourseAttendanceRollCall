"use client"

import { useRouter } from "next/navigation"
import { useState, useTransition } from "react"
import { Dialog } from "@/components/shared/Dialog"
import { usePreferences } from "@/components/shared/PreferencesProvider"

export function DeleteStudentButton({
  studentId,
  studentName
}: {
  studentId: string
  studentName: string
}) {
  const router = useRouter()
  const { t, apiErrorMessage } = usePreferences()
  const [error, setError] = useState("")
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)
  const [isPending, startTransition] = useTransition()

  async function deleteStudent() {
    setError("")
    setIsDeleting(true)
    try {
      const response = await fetch(`/api/students/${studentId}?confirmed=true`, {
        method: "DELETE"
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) {
        setError(apiErrorMessage(body, "刪除學生失敗", "Failed to delete the student"))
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
        {isDeleting || isPending ? t("刪除中", "Deleting") : t("刪除", "Delete")}
      </button>
      {error && <span style={{ color: "var(--color-error-text)", marginLeft: 8 }}>{error}</span>}
      <Dialog
        title={t("刪除學生", "Delete student")}
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
      >
        <p>
          {t(
            `確定要刪除「${studentName}」？此操作會刪除學生資料、選課關聯、請假與點名紀錄，無法復原。`,
            `Delete “${studentName}”? This deletes the student record, enrollments, leave and attendance records. This cannot be undone.`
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
            onClick={deleteStudent}
          >
            {t("確認刪除", "Delete")}
          </button>
        </div>
      </Dialog>
    </span>
  )
}
