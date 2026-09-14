import { isFinalizableSessionStatus } from "@/lib/ragic-sync"
import { isCheckedInAttendanceStatus } from "@/lib/status-label"

/**
 * 管理員手動修改出席狀態時要寫入的簽到時間。
 *
 * 1. 既有簽到時間一律保留：更正狀態或改為請假都不應該清掉歷史資料。
 * 2. 沒有既有簽到時間時，只有「仍在進行中」的課次才會以當下時間補上；
 *    已結束（closed／expired／voided）的課次不猜測簽到時間，避免把管理員
 *    的編輯時間當成學生的實際簽到時間回寫到 Ragic。
 */
export function resolveManualAttendedAt(input: {
  status: string
  current: Date | null
  sessionStatus: string | null | undefined
}): Date | null {
  if (input.current) return input.current
  if (!isCheckedInAttendanceStatus(input.status)) return null
  return isFinalizableSessionStatus(input.sessionStatus ?? "") ? null : new Date()
}
