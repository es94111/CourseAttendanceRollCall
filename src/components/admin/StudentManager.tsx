"use client"

import { useRouter } from "next/navigation"
import { useRef, useState, useTransition } from "react"
import { usePreferences } from "@/components/shared/PreferencesProvider"

export function StudentManager({ courseId }: { courseId: string }) {
  const router = useRouter()
  const { t, apiErrorMessage } = usePreferences()
  const formRef = useRef<HTMLFormElement>(null)
  const [error, setError] = useState("")
  const [message, setMessage] = useState("")
  const [isPending, startTransition] = useTransition()
  const [isSaving, setIsSaving] = useState(false)

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError("")
    setMessage("")

    const formData = new FormData(event.currentTarget)
    const payload = {
      studentCode: String(formData.get("studentCode") ?? "").trim(),
      name: String(formData.get("name") ?? "").trim(),
      googleEmail: String(formData.get("googleEmail") ?? "").trim()
    }

    setIsSaving(true)
    const response = await fetch(`/api/courses/${courseId}/students`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    })
    const body = await response.json().catch(() => ({}))
    setIsSaving(false)
    if (!response.ok) {
      setError(apiErrorMessage(body, "新增學生失敗", "Failed to add the student"))
      return
    }

    formRef.current?.reset()
    setMessage(
      apiErrorMessage(body, "學生已新增並加入課程", "Student created and added to the course")
    )
    startTransition(() => router.refresh())
  }

  return (
    <section className="panel roster-tool-card">
      <div className="panel-header">
        <div>
          <p className="section-kicker">{t("單筆新增", "Add one")}</p>
          <h2>{t("新增學生", "Add a student")}</h2>
          <p>
            {t(
              "名單中還沒有這位學生時使用。",
              "Use this when the student is not on any roster yet."
            )}
          </p>
        </div>
      </div>
      <form ref={formRef} onSubmit={onSubmit}>
        <div className="field">
          <label htmlFor="new-student-code">{t("學號（選填）", "Student ID (optional)")}</label>
          <input
            id="new-student-code"
            name="studentCode"
            placeholder={t("例如：S113001", "e.g. S113001")}
          />
        </div>
        <div className="field">
          <label htmlFor="new-student-name">{t("姓名", "Name")}</label>
          <input
            id="new-student-name"
            name="name"
            placeholder={t("課程名單上的姓名", "Name as it appears on the roster")}
            required
          />
        </div>
        <div className="field">
          <label htmlFor="new-student-email">
            {t("Google Email（選填）", "Google email (optional)")}
          </label>
          <input
            id="new-student-email"
            name="googleEmail"
            type="email"
            placeholder={t("未綁定可先留空", "Leave blank if not linked yet")}
          />
        </div>
        <button className="btn roster-tool-action" type="submit" disabled={isPending || isSaving}>
          {isPending || isSaving ? t("新增中…", "Adding…") : t("新增並加入課程", "Add to course")}
        </button>
      </form>
      <p className="tool-hint">
        {t(
          "尚未填寫 Google Email 的學生無法簽到；請由管理員先完成帳號綁定，避免身分被冒用。",
          "Students without a Google email cannot check in. An administrator must link the account first to prevent impersonation."
        )}
      </p>
      {message && (
        <p className="inline-feedback success" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="inline-feedback error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
