import { stringify } from "csv-stringify/sync"
import { isCheckedInAttendanceStatus } from "@/lib/status-label"
import { toTaipeiDate, toTaipeiDateTime } from "@/lib/time"

const FORMULA_PREFIX = /^[=+\-@|%\t\r]/

export function sanitizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return ""
  const text = String(value)
  // 兩個檢查都要保留：
  // 1) 原始第一字元檢查——\t、\r 本身就是公式觸發字元（如 "\tHi"），
  //    必須直接命中；它們同時屬於 \s，下面的 probe 會先被剝掉而漏檢。
  // 2) 正規化檢查——試算表軟體判讀時會先忽略開頭空白，只查第一字元
  //    會被「空白 + 公式符號」（如 " =…"）繞過（CSV injection），故再
  //    剝除開頭空白／BOM 後判斷一次。任一命中就在原文前加單引號中和。
  const probe = text.replace(/^[\s\uFEFF]+/, "")
  return FORMULA_PREFIX.test(text) || FORMULA_PREFIX.test(probe) ? `'${text}` : text
}

export type MatrixStudent = {
  id: string
  name?: string | null
  studentCode?: string | null
}

export type MatrixSession = {
  id: string
  createdAt: Date | string
}

export type MatrixRecord = {
  status?: string | null
  attendedAt?: Date | string | null
}

function taipeiTime(date: Date | string | null | undefined): string {
  return toTaipeiDateTime(date)?.slice(11, 16) ?? ""
}

/**
 * 出席矩陣 CSV（v0.14.1）：直列是學生、橫列是日期。
 * 第一欄學生姓名、第二欄學號，之後每一個場次一欄，欄位標題為台北日期
 * `YYYY-MM-DD`；同一天有多個場次時，該天的欄位標題一律加開始時間區分
 * （例如 `2026-12-10 09:00`），不可出現重複欄名。場次按建立時間升序，
 * 由呼叫端先排好順序傳入。
 * 格子內容：實際簽到（on_time／late）寫 `{status} {HH:mm}`（台北時間，
 * 狀態碼沿用原始值）；缺席寫 `absent`（不帶時間）；請假等其他狀態只寫
 * 狀態碼；沒有紀錄的學生格子寫 `absent`（與「無紀錄即 absent」一致）。
 * 每一格（含欄位標題、學生姓名、學號）都經 sanitizeCsvCell 中和，
 * 學生姓名若以 `=` 等公式字元開頭仍會被加單引號，不可繞過。
 */
export function attendanceMatrixToCsv(
  students: MatrixStudent[],
  sessions: MatrixSession[],
  recordsByStudentSession: Map<string, MatrixRecord>
): string {
  const dates = sessions.map((session) => toTaipeiDate(session.createdAt) ?? "")
  const dateCounts = new Map<string, number>()
  for (const date of dates) dateCounts.set(date, (dateCounts.get(date) ?? 0) + 1)
  const headers = [
    "學生姓名",
    "學號",
    ...sessions.map((session, index) => {
      const date = dates[index]
      // 同一天有多個場次才加時間區分；只有一場時標題維持純日期。
      return dateCounts.get(date) === 1 ? date : `${date} ${taipeiTime(session.createdAt)}`
    })
  ]

  const rows = students.map((student) => {
    const cells = sessions.map((session) => {
      const record = recordsByStudentSession.get(`${student.id}:${session.id}`)
      const status = record?.status ?? "absent"
      if (isCheckedInAttendanceStatus(status)) {
        const time = taipeiTime(record?.attendedAt)
        return time ? `${status} ${time}` : status
      }
      return status
    })
    return [student.name ?? "", student.studentCode ?? "", ...cells]
  })

  return stringify(
    [headers, ...rows].map((row) => row.map((cell) => sanitizeCsvCell(cell))),
    { header: false }
  )
}
