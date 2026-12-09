"use client"

import { useMemo, useState } from "react"
import { AdminOnlyAction } from "@/components/admin/AdminOnlyAction"
import { DeleteStudentDataButton } from "@/components/admin/DeleteStudentDataButton"
import { EditStudentButton } from "@/components/admin/EditStudentButton"
import { RemoveStudentFromCourseButton } from "@/components/admin/RemoveStudentFromCourseButton"
import { usePreferences } from "@/components/shared/PreferencesProvider"

interface CourseStudentRow {
  id: string
  studentCode: string | null
  name: string
  googleEmail: string | null
  /** 此學生在操作者無權存取的課程仍有選課或紀錄，只能由管理員編輯或刪除個資。 */
  adminOnly?: boolean
}

export function CourseStudentTable({
  courseId,
  students,
  readonly = false,
  archived = false,
  canDeleteData = true
}: {
  courseId: string
  students: CourseStudentRow[]
  /** 編輯／移出名單的唯讀（課程封存或缺少 student_update）。 */
  readonly?: boolean
  /** 課程是否已封存：個資刪除只受此狀態與 student_delete 權限影響，不受編輯權限連動。 */
  archived?: boolean
  canDeleteData?: boolean
}) {
  const { t } = usePreferences()
  const [query, setQuery] = useState("")
  const [sortKey, setSortKey] = useState<"code" | "name" | "email">("code")
  const rows = useMemo(() => {
    const normalized = query.trim().toLowerCase()
    return students
      .filter((student) =>
        [student.studentCode ?? "", student.name, student.googleEmail ?? ""]
          .join(" ")
          .toLowerCase()
          .includes(normalized)
      )
      .sort((a, b) => {
        if (sortKey === "name") return a.name.localeCompare(b.name, "zh-Hant")
        if (sortKey === "email") return (a.googleEmail ?? "").localeCompare(b.googleEmail ?? "")
        return (a.studentCode ?? "").localeCompare(b.studentCode ?? "")
      })
  }, [query, sortKey, students])

  return (
    <div>
      <div className="toolbar">
        <input
          placeholder={t("搜尋學號、姓名、Email", "Search student ID, name or email")}
          aria-label={t("搜尋學生", "Search students")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <select
          aria-label={t("排序", "Sort")}
          value={sortKey}
          onChange={(event) => setSortKey(event.target.value as typeof sortKey)}
        >
          <option value="code">{t("依學號排序", "Sort by student ID")}</option>
          <option value="name">{t("依姓名排序", "Sort by name")}</option>
          <option value="email">{t("依 Email 排序", "Sort by email")}</option>
        </select>
      </div>
      {rows.length === 0 ? (
        <p className="empty-state">{t("沒有符合條件的學生。", "No students match.")}</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>{t("學號", "Student ID")}</th>
              <th>{t("姓名", "Name")}</th>
              <th>Google Email</th>
              <th>{t("資料", "Details")}</th>
              <th>{t("課程", "Course")}</th>
              <th>{t("個資", "Personal data")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((student) => (
              <tr key={student.id}>
                <td>{student.studentCode ?? "-"}</td>
                <td>{student.name}</td>
                <td>{student.googleEmail ?? "-"}</td>
                <td>
                  {readonly ? (
                    "-"
                  ) : student.adminOnly ? (
                    <AdminOnlyAction label={t("編輯", "Edit")} />
                  ) : (
                    <EditStudentButton student={student} />
                  )}
                </td>
                <td>
                  {readonly ? (
                    "-"
                  ) : (
                    <RemoveStudentFromCourseButton courseId={courseId} studentId={student.id} />
                  )}
                </td>
                <td>
                  {archived || !canDeleteData ? (
                    "-"
                  ) : student.adminOnly ? (
                    <AdminOnlyAction label={t("刪除個資", "Delete personal data")} />
                  ) : (
                    <DeleteStudentDataButton studentId={student.id} />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
