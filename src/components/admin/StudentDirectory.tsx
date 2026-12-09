"use client"

import { useMemo, useState } from "react"
import { AdminOnlyAction } from "@/components/admin/AdminOnlyAction"
import { DeleteStudentButton } from "@/components/admin/DeleteStudentButton"
import { EditStudentButton } from "@/components/admin/EditStudentButton"
import { usePreferences } from "@/components/shared/PreferencesProvider"

interface StudentRow {
  id: string
  studentCode: string | null
  name: string
  googleEmail: string | null
  /** 此學生在操作者無權存取的課程仍有選課或紀錄，只能由管理員編輯／刪除。 */
  adminOnly?: boolean
  courses: Array<{ id: string; name: string }>
}

export function StudentDirectory({
  students,
  scoped = false,
  canUpdate = true,
  canDelete = true
}: {
  students: StudentRow[]
  /** 名冊是否只包含操作者可管理課程的學生。 */
  scoped?: boolean
  canUpdate?: boolean
  canDelete?: boolean
}) {
  const { t } = usePreferences()
  const [query, setQuery] = useState("")
  const [linkedOnly, setLinkedOnly] = useState(false)
  const rows = useMemo(() => {
    const normalized = query.trim().toLowerCase()
    return students.filter((student) => {
      const matches = [
        student.studentCode ?? "",
        student.name,
        student.googleEmail ?? "",
        ...student.courses.map((course) => course.name)
      ]
        .join(" ")
        .toLowerCase()
        .includes(normalized)
      return matches && (!linkedOnly || Boolean(student.googleEmail))
    })
  }, [linkedOnly, query, students])

  return (
    <section className="panel data-panel">
      <div className="panel-header">
        <div>
          <h2>
            {scoped ? t("我的課程學生", "Students in my courses") : t("全部學生", "All students")}
          </h2>
          <p>
            {t(
              "編輯身分資料，或確認學生所屬課程與帳號綁定狀態。",
              "Edit identity details, or check each student's courses and account link status."
            )}
          </p>
        </div>
        <span className="count-badge">
          {t(`${students.length} 位學生`, `${students.length} students`)}
        </span>
      </div>
      <div className="filter-bar">
        <div className="search-field">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-4-4" />
          </svg>
          <label className="sr-only" htmlFor="student-search">
            {t("搜尋學生", "Search students")}
          </label>
          <input
            id="student-search"
            type="search"
            placeholder={t(
              "搜尋學號、姓名、Email 或課程",
              "Search student ID, name, email or course"
            )}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <button type="button" className="clear-search" onClick={() => setQuery("")}>
              {t("清除", "Clear")}
            </button>
          )}
        </div>
        <label className="check-filter">
          <input
            type="checkbox"
            checked={linkedOnly}
            onChange={(event) => setLinkedOnly(event.target.checked)}
          />
          <span>{t("只看已綁定帳號", "Linked accounts only")}</span>
        </label>
      </div>
      {rows.length === 0 ? (
        <div className="empty-state compact">
          <h2>{t("沒有符合條件的學生", "No students match")}</h2>
          <p>
            {t(
              "請調整搜尋文字或取消綁定篩選。",
              "Try a different search or turn off the linked-account filter."
            )}
          </p>
          <button
            className="btn secondary"
            type="button"
            onClick={() => {
              setQuery("")
              setLinkedOnly(false)
            }}
          >
            {t("清除篩選", "Clear filters")}
          </button>
        </div>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>{t("學號", "Student ID")}</th>
                <th>{t("姓名", "Name")}</th>
                <th>Google Email</th>
                <th>{t("課程", "Courses")}</th>
                <th>{t("資料", "Details")}</th>
                <th>{t("操作", "Actions")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((student) => (
                <tr key={student.id}>
                  <td>
                    {student.studentCode ?? (
                      <span className="text-muted">{t("未填寫", "Not provided")}</span>
                    )}
                  </td>
                  <td>
                    <strong>{student.name}</strong>
                  </td>
                  <td>
                    {student.googleEmail ? (
                      <span className="badge success">{t("已綁定", "Linked")}</span>
                    ) : (
                      <span className="badge muted">{t("待綁定", "Not linked")}</span>
                    )}
                    {student.googleEmail && (
                      <span className="table-secondary email-value">{student.googleEmail}</span>
                    )}
                  </td>
                  <td>{student.courses.map((course) => course.name).join(t("、", ", ")) || "-"}</td>
                  <td>
                    {!canUpdate ? (
                      "-"
                    ) : student.adminOnly ? (
                      <AdminOnlyAction label={t("編輯", "Edit")} />
                    ) : (
                      <EditStudentButton student={student} />
                    )}
                  </td>
                  <td>
                    {!canDelete ? (
                      "-"
                    ) : student.adminOnly ? (
                      <AdminOnlyAction label={t("刪除", "Delete")} tone="danger" />
                    ) : (
                      <DeleteStudentButton studentId={student.id} studentName={student.name} />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
