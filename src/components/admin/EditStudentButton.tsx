"use client"

import { useRouter } from "next/navigation"
import { useState, useTransition } from "react"
import { Dialog } from "@/components/shared/Dialog"
import { usePreferences } from "@/components/shared/PreferencesProvider"

interface StudentInput {
  id: string
  studentCode: string | null
  name: string
  googleEmail: string | null
}

export function EditStudentButton({ student }: { student: StudentInput }) {
  const router = useRouter()
  const { t, apiErrorMessage } = usePreferences()
  const [open, setOpen] = useState(false)
  const [error, setError] = useState("")
  const [isSaving, setIsSaving] = useState(false)
  const [isPending, startTransition] = useTransition()

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError("")
    const formData = new FormData(event.currentTarget)
    const payload = {
      studentCode: String(formData.get("studentCode") ?? "").trim(),
      name: String(formData.get("name") ?? "").trim(),
      googleEmail: String(formData.get("googleEmail") ?? "").trim()
    }
    setIsSaving(true)
    const response = await fetch(`/api/students/${student.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    })
    const body = await response.json().catch(() => ({}))
    setIsSaving(false)
    if (!response.ok) {
      setError(apiErrorMessage(body, "更新學生資料失敗", "Failed to update the student"))
      return
    }
    setOpen(false)
    startTransition(() => router.refresh())
  }

  return (
    <>
      <button className="btn secondary" type="button" onClick={() => setOpen(true)}>
        {t("編輯", "Edit")}
      </button>
      <Dialog title={t("編輯學生資料", "Edit student")} open={open} onClose={() => setOpen(false)}>
        <form onSubmit={onSubmit}>
          <div className="field">
            <label htmlFor="edit-student-code">{t("學號", "Student ID")}</label>
            <input
              id="edit-student-code"
              name="studentCode"
              defaultValue={student.studentCode ?? ""}
            />
          </div>
          <div className="field">
            <label htmlFor="edit-student-name">{t("姓名", "Name")}</label>
            <input id="edit-student-name" name="name" defaultValue={student.name} required />
          </div>
          <div className="field">
            <label htmlFor="edit-student-google-email">Google Email</label>
            <input
              id="edit-student-google-email"
              name="googleEmail"
              type="email"
              defaultValue={student.googleEmail ?? ""}
            />
            <p className="text-muted" style={{ margin: "6px 0 0", fontSize: "0.8125rem" }}>
              {t(
                "清空 Email 並儲存即可解除 Google 帳號綁定。",
                "Clear the email and save to unlink the Google account."
              )}
            </p>
          </div>
          {error && <p style={{ color: "var(--color-error-text)" }}>{error}</p>}
          <div className="toolbar dialog-actions">
            <button
              className="btn secondary"
              type="button"
              disabled={isSaving || isPending}
              onClick={() => setOpen(false)}
            >
              {t("取消", "Cancel")}
            </button>
            <button className="btn" type="submit" disabled={isSaving || isPending}>
              {isSaving || isPending ? t("儲存中", "Saving") : t("儲存", "Save")}
            </button>
          </div>
        </form>
      </Dialog>
    </>
  )
}
