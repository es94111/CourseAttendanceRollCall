"use client"

import { useRouter } from "next/navigation"
import { useEffect, useState, useTransition } from "react"
import { usePreferences } from "@/components/shared/PreferencesProvider"

interface StudentOption {
  id: string
  studentCode: string | null
  name: string
}

const SEARCH_DELAY_MS = 300

export function ExistingStudentPicker({ courseId }: { courseId: string }) {
  const router = useRouter()
  const { t, apiErrorMessage } = usePreferences()
  const [query, setQuery] = useState("")
  const [results, setResults] = useState<StudentOption[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [searchedInput, setSearchedInput] = useState<{ courseId: string; query: string } | null>(
    null
  )
  const [isSearching, setIsSearching] = useState(false)
  const [studentId, setStudentId] = useState("")
  const [error, setError] = useState("")
  const [searchError, setSearchError] = useState("")
  const [message, setMessage] = useState("")
  const [isAdding, setIsAdding] = useState(false)
  const [isPending, startTransition] = useTransition()

  const trimmedQuery = query.trim()
  const searched =
    !isSearching && searchedInput?.courseId === courseId && searchedInput.query === trimmedQuery
  const options = searched ? results : []
  const selectedStudent = options.find((student) => student.id === studentId)

  // 停止輸入一小段時間後才查詢；輸入改變時取消尚未完成的上一次查詢。
  useEffect(() => {
    setStudentId("")
    setSearchError("")
    if (!trimmedQuery) {
      setResults([])
      setHasMore(false)
      setSearchedInput(null)
      setIsSearching(false)
      return
    }
    const controller = new AbortController()
    setIsSearching(true)
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(
          `/api/courses/${courseId}/students/search?q=${encodeURIComponent(trimmedQuery)}`,
          { signal: controller.signal }
        )
        const body = await response.json().catch(() => ({}))
        if (controller.signal.aborted) return
        if (!response.ok) {
          setResults([])
          setHasMore(false)
          setSearchError(apiErrorMessage(body, "搜尋學生失敗", "Failed to search students"))
        } else {
          setResults(Array.isArray(body.results) ? body.results : [])
          setHasMore(Boolean(body.hasMore))
        }
        setSearchedInput({ courseId, query: trimmedQuery })
        setIsSearching(false)
      } catch {
        if (controller.signal.aborted) return
        setResults([])
        setHasMore(false)
        setSearchError(t("搜尋學生失敗", "Failed to search students"))
        setSearchedInput({ courseId, query: trimmedQuery })
        setIsSearching(false)
      }
    }, SEARCH_DELAY_MS)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [apiErrorMessage, courseId, t, trimmedQuery])

  async function addStudent() {
    setError("")
    setMessage("")
    if (!selectedStudent) {
      setError(t("請選擇學生", "Please choose a student"))
      return
    }
    setIsAdding(true)
    try {
      const response = await fetch(`/api/courses/${courseId}/students`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ studentId: selectedStudent.id })
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) {
        setError(apiErrorMessage(body, "加入學生失敗", "Failed to add the student"))
        return
      }
      setQuery("")
      setMessage(t("學生已加入課程", "Student added to the course"))
      startTransition(() => router.refresh())
    } finally {
      setIsAdding(false)
    }
  }

  return (
    <section className="panel roster-tool-card">
      <div className="panel-header">
        <div>
          <p className="section-kicker">{t("跨課程沿用", "Reuse across courses")}</p>
          <h2>{t("加入既有學生", "Add an existing student")}</h2>
          <p>
            {t(
              "學生已存在於其他課程時，以姓名或學號搜尋後加入，不必重複建立資料。",
              "If the student already exists in another course, search by name or student ID and add them instead of creating them again."
            )}
          </p>
        </div>
      </div>
      <div className="field">
        <label htmlFor="existing-student-search">{t("輸入姓名或學號", "Name or student ID")}</label>
        <input
          id="existing-student-search"
          type="search"
          autoComplete="off"
          maxLength={64}
          value={query}
          onChange={(event) => {
            setMessage("")
            setError("")
            setQuery(event.target.value)
          }}
        />
      </div>
      <div className="field">
        <label htmlFor="existing-student">
          {t("選擇尚未加入本課程的學生", "Choose a student who is not in this course yet")}
        </label>
        <select
          id="existing-student"
          value={selectedStudent?.id ?? ""}
          disabled={options.length === 0}
          onChange={(event) => setStudentId(event.target.value)}
        >
          <option value="">
            {isSearching
              ? t("搜尋中…", "Searching…")
              : options.length > 0
                ? t("請選擇學生", "Choose a student")
                : t("請先輸入姓名或學號", "Enter a name or student ID first")}
          </option>
          {options.map((student) => (
            <option key={student.id} value={student.id}>
              {student.studentCode ? `${student.studentCode} ` : ""}
              {student.name}
            </option>
          ))}
        </select>
      </div>
      <button
        className="btn roster-tool-action"
        type="button"
        disabled={isAdding || isPending || !selectedStudent}
        onClick={addStudent}
      >
        {isAdding || isPending ? t("加入中…", "Adding…") : t("加入課程", "Add to course")}
      </button>
      {searched && !searchError && options.length === 0 && (
        <p className="tool-hint">
          {t(
            "找不到符合且尚未加入本課程的學生。",
            "No matching student who is not already in this course."
          )}
        </p>
      )}
      {searched && hasMore && (
        <p className="tool-hint">
          {t(
            "符合的學生超過 20 位，只顯示前 20 位；請輸入更完整的姓名或學號。",
            "More than 20 students match and only the first 20 are shown. Enter a more complete name or student ID."
          )}
        </p>
      )}
      {searched && searchError && (
        <p className="inline-feedback error" role="alert">
          {searchError}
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
