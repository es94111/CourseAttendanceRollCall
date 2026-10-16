export type UserRole = "admin" | "student"
export type CourseStatus = "active" | "archived"
export type SessionStatus = "active" | "closed" | "expired" | "voided"
export type AttendanceStatus = "on_time" | "late" | "leave" | "absent"

export type AuditEventType =
  | "export_attendance"
  | "manual_attendance_override"
  | "leave_record_add"
  | "void_session"
  | "role_change"
  | "delete_student_data"
  | "delete_user"
  | "session_opened"
  | "session_reopened"
  | "session_settings_update"
  | "connection_access_update"
  | "connection_access_block"
  | "allowed_email_domains_update"
  | "system_setting_update"
  | "student_email_bind"
  | "student_email_unbind"
  | "ragic_sync"
  | "ragic_sync_failed"
  | "ragic_manual_resync"
  | "log_retention_cleanup"

export type RagicSyncStatus = "pending" | "syncing" | "success" | "failed"

export type ErrorSeverity = "info" | "warning" | "error" | "critical"

export type ErrorEventCode =
  | "VALIDATION_ERROR"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "PAYLOAD_TOO_LARGE"
  | "AUTH_REQUIRED"
  | "FORBIDDEN"
  | "ORIGIN_UNTRUSTED"
  | "CONNECTION_BLOCKED"
  | "ACCOUNT_MISMATCH"
  | "DOMAIN_NOT_ALLOWED"
  | "TURNSTILE_FAILED"
  | "SESSION_NOT_FOUND"
  | "SESSION_CLOSED"
  | "TOKEN_INVALID"
  | "GOOGLE_EMAIL_MISSING"
  | "STUDENT_NOT_LINKED"
  | "STUDENT_ACCOUNT_MISMATCH"
  | "STUDENT_ALREADY_BOUND"
  | "NOT_ENROLLED"
  | "IP_SHARE_LIMIT_EXCEEDED"
  | "NOT_FOUND"
  | "CONFLICT"
  | "RATE_LIMITED"
  | "INTERNAL_ERROR"

export interface ApiError {
  error: string
  code?: ErrorEventCode
}

export interface CourseResponse {
  id: string
  name: string
  dayOfWeek: number
  startTime: string
  endTime: string
  lateThresholdMinutes: number
  status: CourseStatus
  enrolledCount?: number
  createdAt: string
}

export interface StudentResponse {
  id: string
  studentCode: string | null
  name: string
  googleEmail: string | null
  isGoogleLinked: boolean
}

export interface AttendanceStatsResponse {
  studentId: string
  studentCode: string | null
  name: string
  onTimeCount: number
  lateCount: number
  leaveCount: number
  absentCount: number
  attendanceRate: number
}
