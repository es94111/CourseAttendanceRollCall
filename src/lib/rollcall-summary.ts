import type { AttendanceStatus } from "@/types"

export type LiveCounts = {
  onTimeCount: number
  lateCount: number
  leaveCount: number
  absentCount: number
  enrolledCount: number
  totalCount: number
}

export function tallyRollCall(
  rows: Iterable<{ status: AttendanceStatus; count?: number }>,
  enrolledCount: number
): LiveCounts {
  const result = { on_time: 0, late: 0, absent: 0, leave: 0 }
  for (const row of rows) result[row.status] += row.count ?? 1
  return {
    onTimeCount: result.on_time,
    lateCount: result.late,
    leaveCount: result.leave,
    absentCount: result.absent,
    enrolledCount,
    totalCount: result.on_time + result.late + result.leave + result.absent
  }
}

export function rollCallSummary(counts: LiveCounts) {
  const present = counts.onTimeCount + counts.lateCount
  const remaining = Math.max(0, counts.enrolledCount - counts.totalCount)
  const percent = counts.enrolledCount ? Math.round((present / counts.enrolledCount) * 100) : 0
  return { present, remaining, percent }
}
