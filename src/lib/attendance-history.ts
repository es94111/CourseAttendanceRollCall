import { isCheckedInAttendanceStatus } from "@/lib/status-label"

/**
 * 學生「歷史點名紀錄」自助檢視的純邏輯。
 *
 * 資料最小化原則：歷史清單每筆只顯示「時間＋出席狀態」，因此這裡產出的
 * view model 只包含時間與狀態，不攜帶課程、場次或學生識別資訊，頁面
 * （server component）也只向資料庫選取這幾個欄位。
 */

/**
 * 歷史清單最多顯示的筆數。套用時機在「依顯示時間排序之後」：
 * 重開舊場次產生的新簽到以簽到時間排序，不會因場次時間較舊被漏掉。
 * 全勤判斷不依賴此上限（見 summarizeHistoryGroups）。
 */
export const HISTORY_RECORD_LIMIT = 100

export interface HistoryRecordLike {
  status: string
  /** 實際簽到時間；僅 on_time／late 具有此語意。 */
  attendedAt: Date | string | null
  /** 紀錄建立時間（管理員登記請假／缺席時的時間）。 */
  createdAt: Date | string | null
  /** 該場點名的官方開始時間。 */
  sessionStart: Date | string | null
}

export interface HistoryEntry {
  /** 顯示用時間（ISO 字串由呼叫端格式化）；無任何時間資訊時為 null。 */
  time: Date | null
  status: string
}

function toDate(value: Date | string | null): Date | null {
  if (value === null) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

/**
 * 決定一筆紀錄在歷史清單顯示的「時間」：
 * - 已簽到（準時／遲到）：以實際簽到時間為準；
 * - 請假／缺席：沒有簽到時間，改顯示該場點名的官方開始時間，
 *   避免沿用資料庫中可能殘留的舊簽到時間造成誤導（與
 *   /api/checkin/sessions/[id] 隱藏非簽到狀態 attendedAt 的先例一致）；
 * - 以上皆缺時依序退回紀錄建立時間、簽到時間欄位。
 */
export function pickHistoryRecordTime(record: HistoryRecordLike): Date | null {
  const attendedAt = toDate(record.attendedAt)
  if (isCheckedInAttendanceStatus(record.status) && attendedAt) return attendedAt
  return toDate(record.sessionStart) ?? toDate(record.createdAt) ?? attendedAt
}

/** 將原始紀錄轉為僅含時間＋狀態的清單項目，依時間新到舊排序（無時間者殿後）。 */
export function buildHistoryEntries(records: HistoryRecordLike[]): HistoryEntry[] {
  return records
    .map((record) => ({ time: pickHistoryRecordTime(record), status: record.status }))
    .sort((a, b) => (b.time?.getTime() ?? 0) - (a.time?.getTime() ?? 0))
}

/** 全勤（完美出席）：至少一筆紀錄，且每一筆都是準時。 */
export function isPerfectAttendance(statuses: readonly string[]): boolean {
  return statuses.length > 0 && statuses.every((status) => status === "on_time")
}

export interface HistoryStatusGroup {
  status: string
  count: number
}

/**
 * 以「全部紀錄」的狀態分組計數判斷全勤與總筆數。
 * 顯示清單有筆數上限，但全勤判斷必須涵蓋所有紀錄——若只看顯示中的
 * 前 N 筆，上限外的遲到／缺席會讓慶祝被誤觸發，因此由資料庫端
 * groupBy 計數後交給此函式彙總。
 */
export function summarizeHistoryGroups(groups: readonly HistoryStatusGroup[]): {
  total: number
  isPerfect: boolean
} {
  const total = groups.reduce((sum, group) => sum + group.count, 0)
  const isPerfect =
    total > 0 && groups.every((group) => group.count === 0 || group.status === "on_time")
  return { total, isPerfect }
}
