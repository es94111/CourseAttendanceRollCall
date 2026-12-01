import { stringify } from "csv-stringify/sync"
import { formatIpLocation } from "@/lib/ip-format"
import { toTaipeiIso } from "@/lib/time"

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
