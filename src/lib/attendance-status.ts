export function attendanceStatus(
  attendedAt: Date,
  sessionOpenedAt: Date,
  lateThresholdMinutes: number
) {
  const lateAt = sessionOpenedAt.getTime() + lateThresholdMinutes * 60_000
  return attendedAt.getTime() <= lateAt ? "on_time" : "late"
}
