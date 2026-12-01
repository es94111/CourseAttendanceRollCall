"use client"

import Link from "next/link"
import { useMemo, useState } from "react"
import { ArchiveCourseButton } from "@/components/admin/ArchiveCourseButton"
import { usePreferences } from "@/components/shared/PreferencesProvider"
import { weekdayLabel } from "@/lib/i18n"

interface CourseRow {
  id: string
  name: string
  dayOfWeek: number
  startTime: string
  endTime: string
  lateThresholdMinutes: number
  enrolledCount: number
}

export function CourseListTable({
  courses,
  canDeleteCourse = true
}: {
  courses: CourseRow[]
  canDeleteCourse?: boolean
}) {
  const { locale, t } = usePreferences()
  const [query, setQuery] = useState("")
  const [sortKey, setSortKey] = useState<"name" | "time" | "students">("name")
  const rows = useMemo(() => {
    const normalized = query.trim().toLowerCase()
    return courses
      .filter((course) =>
        [
          course.name,
          String(course.dayOfWeek),
          weekdayLabel(course.dayOfWeek, locale),
          course.startTime,
          course.endTime
        ]
          .join(" ")
          .toLowerCase()
          .includes(normalized)
      )
      .sort((a, b) => {
        if (sortKey === "students") return b.enrolledCount - a.enrolledCount
        if (sortKey === "time")
          return `${a.dayOfWeek}${a.startTime}`.localeCompare(`${b.dayOfWeek}${b.startTime}`)
        return a.name.localeCompare(b.name, "zh-Hant")
      })
  }, [courses, locale, query, sortKey])

  return (
    <section className="panel data-panel">
      <div className="panel-header">
        <div>
          <h2>{t("進行中的課程", "Active courses")}</h2>
          <p>
            {t(
              "選擇課程即可管理名單、開啟點名或查看出席統計。",
              "Choose a course to manage its roster, start a roll call, or view attendance statistics."
            )}
          </p>
        </div>
        <span className="count-badge">
          {t(`${courses.length} 門課程`, `${courses.length} courses`)}
        </span>
      </div>

      <div className="filter-bar">
        <div className="search-field">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-4-4" />
          </svg>
          <label className="sr-only" htmlFor="course-search">
            {t("搜尋課程", "Search courses")}
          </label>
          <input
            id="course-search"
            type="search"
            placeholder={t("搜尋課程名稱、星期或時間", "Search by course name, weekday or time")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <button type="button" className="clear-search" onClick={() => setQuery("")}>
              {t("清除", "Clear")}
            </button>
          )}
        </div>
        <div className="filter-select">
          <label htmlFor="course-sort">{t("排序", "Sort")}</label>
          <select
            id="course-sort"
            value={sortKey}
            onChange={(event) => setSortKey(event.target.value as typeof sortKey)}
          >
            <option value="name">{t("課程名稱", "Course name")}</option>
            <option value="time">{t("上課時間", "Class time")}</option>
            <option value="students">{t("學生人數", "Student count")}</option>
          </select>
        </div>
      </div>
      {rows.length === 0 ? (
        <div className="empty-state">
          <span className="empty-icon" aria-hidden>
            ⌕
          </span>
          <h2>
            {courses.length === 0
              ? t("尚未建立課程", "No courses yet")
              : t("找不到符合條件的課程", "No courses match")}
          </h2>
          <p>
            {courses.length === 0
              ? t(
                  "從上方的「新增課程」開始建立第一門課。",
                  "Use “Add a course” above to create your first course."
                )
              : t("請調整搜尋文字或排序方式。", "Try a different search or sort order.")}
          </p>
          {query && (
            <button className="btn secondary" type="button" onClick={() => setQuery("")}>
              {t("清除搜尋", "Clear search")}
            </button>
          )}
        </div>
      ) : (
        <>
          <p className="filter-summary" aria-live="polite">
            {t(
              `顯示 ${rows.length} / ${courses.length} 門課程`,
              `Showing ${rows.length} of ${courses.length} courses`
            )}
          </p>
          <div className="table-scroll">
            <table className="course-table">
              <thead>
                <tr>
                  <th>{t("課程", "Course")}</th>
                  <th>{t("上課時間", "Class time")}</th>
                  <th>{t("點名設定", "Roll-call settings")}</th>
                  <th>{t("學生", "Students")}</th>
                  <th className="actions-column">{t("操作", "Actions")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((course) => (
                  <tr key={course.id}>
                    <td data-label={t("課程", "Course")}>
                      <Link className="course-name-link" href={`/courses/${course.id}`}>
                        {course.name}
                        <span aria-hidden>→</span>
                      </Link>
                    </td>
                    <td data-label={t("上課時間", "Class time")}>
                      <strong>{weekdayLabel(course.dayOfWeek, locale)}</strong>
                      <span className="table-secondary">
                        {course.startTime}–{course.endTime}
                      </span>
                    </td>
                    <td data-label={t("點名設定", "Roll-call settings")}>
                      <span className="badge muted">
                        {t(
                          `遲到 +${course.lateThresholdMinutes} 分`,
                          `Late after +${course.lateThresholdMinutes} min`
                        )}
                      </span>
                    </td>
                    <td data-label={t("學生", "Students")}>
                      <strong className="tabular">{course.enrolledCount}</strong>
                      <span className="table-secondary">{t(" 人", " students")}</span>
                    </td>
                    <td data-label={t("操作", "Actions")}>
                      <div className="row-actions">
                        <Link className="btn secondary" href={`/statistics/${course.id}`}>
                          {t("看統計", "Statistics")}
                        </Link>
                        {canDeleteCourse && <ArchiveCourseButton courseId={course.id} />}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  )
}
