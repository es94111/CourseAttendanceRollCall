import { DEFAULT_LOCALE, type Locale, type LocalizedText, localized } from "@/lib/i18n"
import type { AttendanceStatus, CourseStatus, SessionStatus } from "@/types"

const ATTENDANCE_STATUS_LABELS: Record<AttendanceStatus, LocalizedText> = {
  on_time: { zh: "準時", en: "On time" },
  late: { zh: "遲到", en: "Late" },
  leave: { zh: "請假", en: "Leave" },
  absent: { zh: "缺席", en: "Absent" }
}

const SESSION_STATUS_LABELS: Record<SessionStatus, LocalizedText> = {
  active: { zh: "進行中", en: "Active" },
  closed: { zh: "已關閉", en: "Closed" },
  expired: { zh: "已逾時", en: "Expired" },
  voided: { zh: "已作廢", en: "Voided" }
}

const COURSE_STATUS_LABELS: Record<CourseStatus, LocalizedText> = {
  active: { zh: "使用中", en: "Active" },
  archived: { zh: "已封存", en: "Archived" }
}

function lookupLabel<T extends string>(
  labels: Record<T, LocalizedText>,
  status: string | null | undefined,
  locale: Locale
) {
  return status && Object.hasOwn(labels, status)
    ? localized(labels[status as T], locale)
    : (status ?? "-")
}

/** 預設輸出中文：Ragic 同步、CSV 匯出與伺服器紀錄都依賴中文狀態名稱。 */
export function attendanceStatusLabel(
  status: string | null | undefined,
  locale: Locale = DEFAULT_LOCALE
) {
  return lookupLabel(ATTENDANCE_STATUS_LABELS, status, locale)
}

/**
 * 只有實際完成簽到的狀態才具有「簽到時間」語意；請假與缺席的紀錄仍可能在
 * 資料庫保留先前的簽到時間，畫面與匯出必須據此隱藏，避免顯示誤導的時間。
 */
export function isCheckedInAttendanceStatus(status: string | null | undefined) {
  return status === "on_time" || status === "late"
}

export function sessionStatusLabel(
  status: string | null | undefined,
  locale: Locale = DEFAULT_LOCALE
) {
  return lookupLabel(SESSION_STATUS_LABELS, status, locale)
}

export function courseStatusLabel(
  status: string | null | undefined,
  locale: Locale = DEFAULT_LOCALE
) {
  return lookupLabel(COURSE_STATUS_LABELS, status, locale)
}
