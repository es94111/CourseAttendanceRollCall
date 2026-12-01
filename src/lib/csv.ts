import { stringify } from "csv-stringify/sync"
import { formatIpLocation } from "@/lib/ip-format"
import { toTaipeiIso } from "@/lib/time"

const FORMULA_PREFIX = /^[=+\-@|%\t\r]/

export function sanitizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return ""
  const text = String(value)
  // 試算表軟體在判讀儲存格時會先忽略開頭的空白字元，因此只檢查第一個
  // 字元會被「空白 + 公式符號」繞過（CSV injection）。先剝除開頭空白
  // 再判斷公式前綴，命中時在原文前加上單引號中和公式語意。
  const probe = text.replace(/^[\s\uFEFF]+/, "")
  return FORMULA_PREFIX.test(probe) ? `'${text}` : text
}

export function attendanceRowsToCsv(rows: Array<Record<string, any>>) {
  return stringify(
    rows.map((row) => ({
      學生姓名: sanitizeCsvCell(row.student?.name ?? row.name ?? ""),
      學號: sanitizeCsvCell(row.student?.studentCode ?? row.studentCode ?? ""),
      課次日期: sanitizeCsvCell(toTaipeiIso(row.session?.createdAt ?? row.createdAt) ?? ""),
      點名狀態: sanitizeCsvCell(row.status),
      點名時間: sanitizeCsvCell(toTaipeiIso(row.attendedAt) ?? ""),
      "IP 位址": sanitizeCsvCell(row.ipAddress ?? ""),
      "IP 國家": sanitizeCsvCell(formatIpLocation(row.ipCountry, row.ipCountryName)),
      裝置資訊: sanitizeCsvCell(row.userAgent ?? "")
    })),
    { header: true }
  )
}
