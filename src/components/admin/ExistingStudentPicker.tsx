"use client"

import { useRouter } from "next/navigation"
import { useEffect, useMemo, useState, useTransition } from "react"
import { usePreferences } from "@/components/shared/PreferencesProvider"

interface StudentOption {
  id: string
  studentCode: string | null
  name: string
  googleEmail: string | null
}

export function ExistingStudentPicker({
  courseId,
  enrolledStudentIds
}: {
  courseId: string
  enrolledStudentIds: string[]
}) {
  const router = useRouter()
  const { t, apiErrorMessage } = usePreferences()
  const [students, setStudents] = useState<StudentOption[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [studentId, setStudentId] = useState("")
  const [error, setError] = useState("")
  const [loadFailed, setLoadFailed] = useState(false)
  const [message, setMessage] = useState("")
  const [isPending, startTransition] = useTransition()

  useEffect(() => {
    fetch("/api/students")
      .then((response) => response.json())
      .then((body) => setStudents(Array.isArray(body) ? body : []))
      .catch(() => setLoadFailed(true))
      .finally(() => setIsLoading(false))
  }, [])

  const options = useMemo(
    () => students.filter((student) => !enrolledStudentIds.includes(student.id)),
    [students, enrolledStudentIds]
  )

  async function addStudent() {
    setError("")
    setMessage("")
    if (!studentId) {
      setError(t("請選擇學生", "Please choose a student"))
      return
    }
    const response = await fetch(`/api/courses/${courseId}/students`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ studentId })
    })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) {
      setError(apiErrorMessage(body, "加入學生失敗", "Failed to add the student"))
      return
    }
    setStudentId("")
    setMessage(t("學生已加入課程", "Student added to the course"))
    startTransition(() => router.refresh())
  }

  return (
    <section className="panel roster-tool-card">
      <div className="panel-header">
        <div>
          <p className="section-kicker">{t("跨課程沿用", "Reuse across courses")}</p>
          <h2>{t("加入既有學生", "Add an existing student")}</h2>
          <p>
            {t(
              "學生已存在於其他課程時，不必重複建立資料。",
              "If the student already exists in another course, there is no need to create them again."
            )}
          </p>
        </div>
      </div>
      <div className="field">
        <label htmlFor="existing-student">
          {t("選擇尚未加入本課程的學生", "Choose a student who is not in this course yet")}
        </label>
        <select
          id="existing-student"
          value={studentId}
          disabled={isLoading || options.length === 0}
          onChange={(event) => setStudentId(event.target.value)}
        >
          <option value="">
            {isLoading
              ? t("正在讀取學生…", "Loading students…")
              : t("請選擇學生", "Choose a student")}
          </option>
          {options.map((student) => (
            <option key={student.id} value={student.id}>
              {student.studentCode ? `${student.studentCode} ` : ""}
              {student.name} {student.googleEmail ? `(${student.googleEmail})` : ""}
            </option>
          ))}
        </select>
      </div>
      <button
        className="btn roster-tool-action"
        type="button"
        disabled={isPending || !studentId}
        onClick={addStudent}
      >
        {isPending ? t("加入中…", "Adding…") : t("加入課程", "Add to course")}
      </button>
      {!isLoading && options.length === 0 && (
        <p className="tool-hint">
          {t("所有既有學生都已加入本課程。", "Every existing student is already in this course.")}
        </p>
      )}
      {loadFailed && (
        <p className="inline-feedback error" role="alert">
          {t("讀取學生清單失敗", "Failed to load the student list")}
        </p>
      )}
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
