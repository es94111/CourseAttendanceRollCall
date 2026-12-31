import { DEFAULT_LOCALE, type Locale, type LocalizedText, localized } from "@/lib/i18n"
import { attendanceStatusLabel } from "@/lib/status-label"

export interface AuditLogRow {
  id: string
  eventType: string
  actorEmail: string
  target: unknown
  oldValue?: unknown
  newValue?: unknown
  reason: string | null
  ipAddress?: string | null
  userAgent?: string | null
  createdAt: string
}

const eventLabels: Record<string, LocalizedText> = {
  export_attendance: { zh: "匯出點名資料", en: "Export attendance" },
  manual_attendance_override: { zh: "手動補登點名", en: "Manual attendance change" },
  leave_record_add: { zh: "新增請假記錄", en: "Add leave record" },
  void_session: { zh: "作廢點名 Session", en: "Void roll-call session" },
  role_change: { zh: "變更使用者角色", en: "Change user role" },
  user_permissions_update: { zh: "更新使用者權限", en: "Update user permissions" },
  delete_student_data: { zh: "刪除學生個資", en: "Delete student personal data" },
  delete_user: { zh: "刪除使用者", en: "Delete user" },
  session_opened: { zh: "開啟點名", en: "Start roll call" },
  session_reopened: { zh: "重新開啟點名", en: "Reopen roll call" },
  session_closed: { zh: "關閉點名", en: "Close roll call" },
  session_expired: { zh: "點名逾時自動關閉", en: "Roll call expired" },
  session_settings_update: { zh: "更新點名設定", en: "Update roll-call settings" },
  course_create: { zh: "建立課程", en: "Create course" },
  course_update: { zh: "更新課程", en: "Update course" },
  course_archive: { zh: "封存課程", en: "Archive course" },
  course_delete: { zh: "永久刪除課程", en: "Permanently delete course" },
  student_create: { zh: "建立學生", en: "Create student" },
  student_delete: { zh: "刪除學生", en: "Delete student" },
  student_import: { zh: "匯入學生", en: "Import students" },
  student_update: { zh: "更新學生資料", en: "Update student" },
  enrollment_add: { zh: "加入課程學生", en: "Add student to course" },
  enrollment_remove: { zh: "移除課程學生", en: "Remove student from course" },
  auth_login: { zh: "使用者登入", en: "User sign-in" },
  auth_logout: { zh: "使用者登出", en: "User sign-out" },
  session_revoke: { zh: "撤銷使用者全部 Session", en: "Revoke all user sessions" },
  audit_log_view: { zh: "檢視稽核紀錄", en: "View audit logs" },
  error_log_view: { zh: "檢視錯誤紀錄", en: "View error logs" },
  connection_access_update: { zh: "更新連線限制", en: "Update connection rules" },
  connection_access_block: { zh: "封鎖連線", en: "Block connection" },
  allowed_email_domains_update: { zh: "更新 Google 登入網域", en: "Update Google sign-in domains" },
  system_setting_update: { zh: "更新系統設定", en: "Update system setting" },
  student_email_bind: { zh: "綁定學生 Email", en: "Link student email" },
  student_email_unbind: { zh: "解除學生 Email 綁定", en: "Unlink student email" },
  ragic_sync: { zh: "Ragic 同步成功", en: "Ragic sync succeeded" },
  ragic_sync_failed: { zh: "Ragic 同步失敗", en: "Ragic sync failed" },
  ragic_manual_resync: { zh: "手動重新同步 Ragic", en: "Manual Ragic resync" },
  log_retention_cleanup: { zh: "到期紀錄清理", en: "Expired log cleanup" }
}

const targetLabels: Record<string, LocalizedText> = {
  userId: { zh: "使用者 ID", en: "User ID" },
  userEmail: { zh: "使用者 Email", en: "User email" },
  userName: { zh: "使用者姓名", en: "User name" },
  userRole: { zh: "使用者角色", en: "User role" },
  courseId: { zh: "課程 ID", en: "Course ID" },
  sessionId: { zh: "點名 Session ID", en: "Roll-call session ID" },
  studentId: { zh: "學生 ID", en: "Student record ID" },
  studentCode: { zh: "學號", en: "Student ID" },
  studentName: { zh: "學生姓名", en: "Student name" },
  attendanceId: { zh: "點名記錄 ID", en: "Attendance record ID" },
  attendanceRecordId: { zh: "點名記錄 ID", en: "Attendance record ID" },
  recordId: { zh: "點名記錄 ID", en: "Attendance record ID" },
  leaveRecordId: { zh: "請假記錄 ID", en: "Leave record ID" },
  startDate: { zh: "開始日期", en: "Start date" },
  endDate: { zh: "結束日期", en: "End date" },
  total: { zh: "筆數", en: "Count" },
  ipAddress: { zh: "IP", en: "IP" },
  ipCountry: { zh: "國家", en: "Country" },
  ipCountryName: { zh: "國家名稱", en: "Country name" },
  ipAsn: { zh: "ASN", en: "ASN" },
  ipAsnName: { zh: "ASN 名稱", en: "ASN name" },
  userAgent: { zh: "瀏覽器", en: "Browser" },
  path: { zh: "路徑", en: "Path" },
  matchedRule: { zh: "命中規則", en: "Matched rule" },
  occurredAt: { zh: "實際發生時間", en: "Occurred at" },
  bindMethod: { zh: "綁定方式", en: "Link method" },
  externalKey: { zh: "Ragic 唯一鍵", en: "Ragic unique key" },
  ragicRecordId: { zh: "Ragic 紀錄 ID", en: "Ragic record ID" },
  studentIds: { zh: "學生 ID 清單", en: "Student IDs" },
  createdStudentIds: { zh: "新建學生 ID 清單", en: "Created student IDs" },
  removed: { zh: "已移除", en: "Removed" },
  provider: { zh: "登入提供者", en: "Sign-in provider" },
  totalRows: { zh: "總列數", en: "Total rows" },
  createdCount: { zh: "新增筆數", en: "Created" },
  skippedCount: { zh: "略過筆數", en: "Skipped" },
  failedCount: { zh: "失敗筆數", en: "Failed" },
  resultCount: { zh: "結果筆數", en: "Result count" },
  closedSessionIds: { zh: "一併關閉的點名 Session", en: "Sessions closed with it" },
  sessionCount: { zh: "點名場次數", en: "Roll-call sessions" },
  auditDeleted: { zh: "清除稽核紀錄筆數", en: "Audit records removed" },
  errorDeleted: { zh: "清除錯誤紀錄筆數", en: "Error records removed" },
  auditCutoff: { zh: "稽核紀錄到期分界", en: "Audit retention cutoff" },
  errorCutoff: { zh: "錯誤紀錄到期分界", en: "Error retention cutoff" },
  batchSize: { zh: "每類紀錄批次上限", en: "Batch limit per log type" }
}

const valueLabels: Record<string, LocalizedText> = {
  qrCodeValiditySeconds: { zh: "QR Code 有效秒數", en: "QR code validity (seconds)" },
  gracePeriodSeconds: { zh: "OAuth 寬限秒數", en: "OAuth grace (seconds)" },
  officialStartTime: { zh: "官方開始時間", en: "Official start time" },
  role: { zh: "角色", en: "Role" },
  status: { zh: "點名狀態", en: "Attendance status" },
  attendedAt: { zh: "點名時間", en: "Check-in time" },
  isManual: { zh: "記錄方式", en: "Record type" },
  googleEmail: { zh: "Google Email", en: "Google email" },
  bindMethod: { zh: "綁定方式", en: "Link method" },
  name: { zh: "姓名", en: "Name" },
  dayOfWeek: { zh: "上課星期", en: "Day of week" },
  startTime: { zh: "開始時間", en: "Start time" },
  endTime: { zh: "結束時間", en: "End time" },
  lateThresholdMinutes: { zh: "遲到門檻（分鐘）", en: "Late threshold (minutes)" }
}

// 伺服器端補上的顯示欄位（含英文版本），不另外列為目標欄位。
const targetDisplayKeys = new Set([
  "courseName",
  "sessionLabel",
  "sessionLabelEn",
  "userDisplay",
  "userDisplayEn",
  "studentDisplay",
  "studentDisplayEn"
])

const dateTimeKeys = new Set([
  "officialStartTime",
  "attendedAt",
  "createdAt",
  "updatedAt",
  "auditCutoff",
  "errorCutoff"
])

// 舊版匯出紀錄以中文「全部時間」作為日期範圍的哨兵值。
const ALL_TIME_SENTINEL = "全部時間"

function objectValue(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function nonEmptyString(value: unknown) {
  return typeof value === "string" && value ? value : null
}

function sameValue(left: unknown, right: unknown) {
  return JSON.stringify(left) === JSON.stringify(right)
}

function text(locale: Locale, zh: string, en: string) {
  return locale === "en" ? en : zh
}

/** 依語系取伺服器補上的顯示文字（英文版欄位以 En 結尾，舊資料沒有時退回中文版）。 */
function displayField(target: Record<string, unknown>, key: string, locale: Locale) {
  if (locale === "en") return nonEmptyString(target[`${key}En`]) ?? nonEmptyString(target[key])
  return nonEmptyString(target[key])
}

function labelFor(labels: Record<string, LocalizedText>, key: string, locale: Locale) {
  const label = labels[key]
  return label ? localized(label, locale) : null
}

function dateRangeValue(value: unknown, locale: Locale) {
  if (value === ALL_TIME_SENTINEL) return text(locale, ALL_TIME_SENTINEL, "All time")
  return value
}

export function eventLabel(eventType: string, locale: Locale = DEFAULT_LOCALE) {
  return labelFor(eventLabels, eventType, locale) ?? eventType
}

export function formatDateTime(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const parts = new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  }).formatToParts(date)
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value ?? ""
  return `${part("year")}/${part("month")}/${part("day")} ${part("hour")}:${part("minute")}:${part("second")}`
}

function formatValue(key: string, value: unknown, locale: Locale, missingLabel = "—") {
  if (value === null || value === undefined || value === "") return missingLabel
  if (key === "status") return attendanceStatusLabel(String(value), locale)
  if (key === "isManual") {
    return value
      ? text(locale, "手動補登／調整", "Manual entry / adjustment")
      : text(locale, "系統點名", "System check-in")
  }
  if (key === "bindMethod") {
    if (value === "name_match")
      return text(locale, "Google 顯示名稱比對", "Google display name match")
    if (value === "email") return text(locale, "Email 設定", "Email setting")
  }
  if (key === "role") {
    if (value === "admin") return text(locale, "管理員", "Administrator")
    if (value === "student") return text(locale, "學生", "Student")
  }
  if (key === "startDate" || key === "endDate") {
    const range = dateRangeValue(value, locale)
    if (typeof range === "string") return range
  }
  if (dateTimeKeys.has(key) && typeof value === "string") return formatDateTime(value)
  if (typeof value === "boolean")
    return value ? text(locale, "是", "Yes") : text(locale, "否", "No")
  if (typeof value === "object") return JSON.stringify(value)
  return String(value)
}

function manualAttendanceDescription(
  log: AuditLogRow,
  target: Record<string, unknown>,
  locale: Locale
) {
  const oldValue = objectValue(log.oldValue)
  const newValue = objectValue(log.newValue)
  const courseName = nonEmptyString(target.courseName)
  const sessionLabel = displayField(target, "sessionLabel", locale)
  const oldStatus = nonEmptyString(oldValue?.status)
  const newStatus = nonEmptyString(newValue?.status)

  if (locale === "en") {
    const student = displayField(target, "studentDisplay", locale) ?? "the student"
    const session =
      courseName && sessionLabel
        ? `${sessionLabel} of “${courseName}”`
        : courseName
          ? `the roll call of “${courseName}”`
          : (sessionLabel ?? "this roll call")
    if (!oldValue && newStatus) {
      return `Added ${session} for ${student} with status “${attendanceStatusLabel(newStatus, locale)}”`
    }
    if (oldStatus && newStatus && oldStatus !== newStatus) {
      return `Changed ${student}'s status in ${session} from “${attendanceStatusLabel(oldStatus, locale)}” to “${attendanceStatusLabel(newStatus, locale)}”`
    }
    if (newStatus) {
      return `Manually confirmed ${student}'s status in ${session} as “${attendanceStatusLabel(newStatus, locale)}”`
    }
    return `Manually adjusted ${student}'s attendance record in ${session}`
  }

  const student = nonEmptyString(target.studentDisplay) ?? "該學生"
  const session =
    courseName && sessionLabel
      ? `「${courseName}」${sessionLabel}`
      : courseName
        ? `課程「${courseName}」的點名`
        : sessionLabel
          ? sessionLabel
          : "這次點名"

  if (!oldValue && newStatus) {
    return `為${student}補登${session}，狀態為「${attendanceStatusLabel(newStatus)}」`
  }
  if (oldStatus && newStatus && oldStatus !== newStatus) {
    return `將${student}在${session}的狀態由「${attendanceStatusLabel(oldStatus)}」更新為「${attendanceStatusLabel(newStatus)}」`
  }
  if (newStatus) {
    return `手動確認${student}在${session}的狀態為「${attendanceStatusLabel(newStatus)}」`
  }
  return `手動調整${student}在${session}的點名記錄`
}

export function formatAuditDescription(log: AuditLogRow, locale: Locale = DEFAULT_LOCALE) {
  const target = objectValue(log.target)
  if (!target) return String(log.target ?? text(locale, "未提供目標資料", "No target details"))
  const en = locale === "en"
  const courseName = String(target.courseName ?? text(locale, "此課程", "this course"))
  const sessionLabel =
    displayField(target, "sessionLabel", locale) ??
    text(locale, "此點名 Session", "this roll-call session")
  const userDisplay =
    displayField(target, "userDisplay", locale) ?? text(locale, "此使用者", "this user")
  const unknown = text(locale, "未知", "unknown")

  switch (log.eventType) {
    case "session_opened":
      return en
        ? `Started ${sessionLabel} of “${courseName}”`
        : `開啟課程「${courseName}」的${sessionLabel}`
    case "session_settings_update": {
      const oldValue = objectValue(log.oldValue)
      const newValue = objectValue(log.newValue)
      if (
        "qrCodeValiditySeconds" in (oldValue ?? {}) ||
        "qrCodeValiditySeconds" in (newValue ?? {})
      ) {
        return en
          ? `Changed the QR code validity from ${oldValue?.qrCodeValiditySeconds ?? "—"} s to ${newValue?.qrCodeValiditySeconds ?? "—"} s`
          : `將 QR Code 有效秒數由 ${oldValue?.qrCodeValiditySeconds ?? "—"} 秒更新為 ${newValue?.qrCodeValiditySeconds ?? "—"} 秒`
      }
      return en
        ? `Updated the settings of ${sessionLabel} of “${courseName}”`
        : `更新課程「${courseName}」${sessionLabel}的設定`
    }
    case "manual_attendance_override":
      return manualAttendanceDescription(log, target, locale)
    case "delete_student_data":
      if (en) {
        return target.studentCode
          ? `Deleted personal data for student ID ${target.studentCode}`
          : "Deleted student personal data"
      }
      return target.studentCode ? `刪除學號 ${target.studentCode} 的學生個資` : "刪除學生個資"
    case "student_email_bind": {
      const studentName = target.studentName ?? target.studentId ?? unknown
      if (en) {
        const method = target.bindMethod === "name_match" ? " (matched by Google display name)" : ""
        return `Linked the Google email of student “${studentName}”${method}`
      }
      const method = target.bindMethod === "name_match" ? "（以 Google 顯示名稱自動比對）" : ""
      return `綁定學生「${studentName}」的 Google Email${method}`
    }
    case "student_email_unbind": {
      const studentName = target.studentName ?? target.studentId ?? unknown
      return en
        ? `Unlinked the Google email of student “${studentName}”`
        : `解除學生「${studentName}」的 Google Email 綁定`
    }
    case "delete_user":
      return en
        ? `Deleted user ${target.userEmail ?? unknown} (role ${target.userRole ?? unknown})`
        : `刪除使用者 ${target.userEmail ?? unknown}（角色 ${target.userRole ?? unknown}）`
    case "export_attendance": {
      const allTime = target.startDate === ALL_TIME_SENTINEL && target.endDate === ALL_TIME_SENTINEL
      if (en) {
        const range = allTime
          ? "for all time"
          : `from ${target.startDate ?? "the earliest"} to ${target.endDate ?? "the latest"}`
        return `Exported attendance for “${courseName}” ${range}, ${target.total ?? "—"} records`
      }
      const range = allTime
        ? ALL_TIME_SENTINEL
        : `${target.startDate ?? "最早"} 至 ${target.endDate ?? "最新"}`
      return `匯出課程「${courseName}」${range} 的點名資料，共 ${target.total ?? "—"} 筆`
    }
    case "leave_record_add":
      return text(
        locale,
        "新增請假記錄並更新點名狀態",
        "Added a leave record and updated attendance"
      )
    case "ragic_sync":
      return en
        ? `Synced ${sessionLabel} of “${courseName}” to Ragic`
        : `同步「${courseName}」${sessionLabel}至 Ragic`
    case "ragic_sync_failed":
      return en
        ? `Failed to sync ${sessionLabel} of “${courseName}” to Ragic`
        : `同步「${courseName}」${sessionLabel}至 Ragic 失敗`
    case "ragic_manual_resync":
      return text(
        locale,
        "管理員手動重新同步 Ragic 資料",
        "An administrator manually resynced Ragic data"
      )
    case "log_retention_cleanup":
      return en
        ? `Removed expired logs under the retention policy: ${target.auditDeleted ?? 0} audit records and ${target.errorDeleted ?? 0} error records`
        : `依保存政策清除已到期的稽核紀錄 ${target.auditDeleted ?? 0} 筆、錯誤紀錄 ${target.errorDeleted ?? 0} 筆`
    case "role_change":
      return en ? `Changed the role of ${userDisplay}` : `變更 ${userDisplay} 的角色`
    case "void_session":
      return en
        ? `Voided ${sessionLabel} of “${courseName}”`
        : `課程「${courseName}」作廢${sessionLabel}`
    case "connection_access_update":
      return en
        ? `Updated connection rules, ${target.total ?? "—"} in total`
        : `更新連線限制規則，共 ${target.total ?? "—"} 筆`
    case "allowed_email_domains_update":
      return en
        ? `Updated Google sign-in domains, ${target.total ?? "—"} in total`
        : `更新 Google 登入網域，共 ${target.total ?? "—"} 個`
    case "connection_access_block": {
      const ip = target.ipAddress ?? text(locale, "未知 IP", "unknown IP")
      if (en) {
        const country = target.ipCountry ? ` (${target.ipCountry})` : ""
        const asn = target.ipAsn ? `, ASN ${target.ipAsn}` : ""
        return `Blocked connection source ${ip}${country}${asn}`
      }
      const country = target.ipCountry ? `（${target.ipCountry}）` : ""
      const asn = target.ipAsn ? `，ASN ${target.ipAsn}` : ""
      return `封鎖連線來源 ${ip}${country}${asn}`
    }
    case "course_create":
      return en ? `Created course “${courseName}”` : `建立課程「${courseName}」`
    case "course_update":
      return en ? `Updated course “${courseName}”` : `更新課程「${courseName}」`
    case "course_archive":
      return en ? `Archived course “${courseName}”` : `封存課程「${courseName}」`
    case "course_delete":
      return en ? `Permanently deleted course “${courseName}”` : `永久刪除課程「${courseName}」`
    case "student_create": {
      const studentName = target.studentName ?? target.studentId ?? unknown
      return en ? `Created student “${studentName}”` : `建立學生「${studentName}」`
    }
    case "student_delete": {
      const studentName = target.studentName ?? target.studentId ?? unknown
      return en ? `Deleted student “${studentName}”` : `刪除學生「${studentName}」`
    }
    case "student_import":
      return en
        ? `Imported students: ${target.createdCount ?? 0} created, ${target.skippedCount ?? 0} skipped, ${target.failedCount ?? 0} failed`
        : `匯入學生：新增 ${target.createdCount ?? 0} 筆、略過 ${target.skippedCount ?? 0} 筆、失敗 ${target.failedCount ?? 0} 筆`
    case "student_update": {
      const studentName = target.studentName ?? target.studentId ?? unknown
      return en ? `Updated student “${studentName}”` : `更新學生「${studentName}」的資料`
    }
    case "enrollment_add": {
      const studentName = target.studentName ?? target.studentId ?? unknown
      return en
        ? `Added student “${studentName}” to “${courseName}”`
        : `將學生「${studentName}」加入課程「${courseName}」`
    }
    case "enrollment_remove": {
      const studentName = target.studentName ?? target.studentId ?? unknown
      return en
        ? `Removed student “${studentName}” from “${courseName}”`
        : `將學生「${studentName}」移出課程「${courseName}」`
    }
    case "session_closed":
      return en
        ? `Closed ${sessionLabel} of “${courseName}”`
        : `關閉課程「${courseName}」的${sessionLabel}`
    case "session_expired":
      return en
        ? `${sessionLabel} of “${courseName}” expired automatically`
        : `課程「${courseName}」的${sessionLabel}逾時自動關閉`
    case "auth_login":
      return en ? `User ${log.actorEmail} signed in` : `使用者 ${log.actorEmail} 登入`
    case "auth_logout":
      return en ? `User ${log.actorEmail} signed out` : `使用者 ${log.actorEmail} 登出`
    case "audit_log_view":
      return en
        ? `Viewed audit logs (${target.resultCount ?? "—"} matching records)`
        : `檢視稽核紀錄（符合 ${target.resultCount ?? "—"} 筆）`
    case "error_log_view":
      return en
        ? `Viewed error logs (${target.resultCount ?? "—"} matching records)`
        : `檢視錯誤紀錄（符合 ${target.resultCount ?? "—"} 筆）`
    case "user_permissions_update":
      if (target.handoff === "grant")
        return en
          ? `Granted one roll call for ${courseName} to ${userDisplay}`
          : `委託 ${userDisplay} 代開「${courseName}」一次`
      if (target.handoff === "revoke")
        return en
          ? `Revoked roll call for ${courseName} from ${userDisplay}`
          : `收回 ${userDisplay} 的「${courseName}」代開權限`
      return en
        ? `Updated the granular permissions of ${userDisplay}`
        : `更新 ${userDisplay} 的細粒度權限`
    default:
      return auditTargetEntries(log, locale)
        .map(([key, value]) => `${key}${text(locale, "：", ": ")}${value}`)
        .join(text(locale, "，", ", "))
  }
}

export function auditTargetEntries(
  log: AuditLogRow,
  locale: Locale = DEFAULT_LOCALE
): Array<[string, string]> {
  const target = objectValue(log.target)
  if (!target) return [[text(locale, "目標", "Target"), String(log.target ?? "—")]]

  const courseLabel = text(locale, "課程", "Course")
  const studentLabel = text(locale, "學生", "Student")
  const sessionLabel = displayField(target, "sessionLabel", locale)
  const studentDisplay = displayField(target, "studentDisplay", locale)
  const userDisplay = displayField(target, "userDisplay", locale)

  if (log.eventType === "manual_attendance_override") {
    const entries: Array<[string, string]> = []
    if (target.courseName) entries.push([courseLabel, String(target.courseName)])
    if (sessionLabel) entries.push([text(locale, "點名場次", "Roll call"), sessionLabel])
    if (studentDisplay) entries.push([studentLabel, studentDisplay])
    else if (target.studentId) {
      entries.push([text(locale, "學生 ID", "Student record ID"), String(target.studentId)])
    }
    const recordId = target.attendanceRecordId ?? target.attendanceId ?? target.recordId
    if (recordId) {
      entries.push([text(locale, "點名記錄 ID", "Attendance record ID"), String(recordId)])
    }
    return entries.length > 0
      ? entries
      : [[text(locale, "目標", "Target"), text(locale, "點名記錄", "Attendance record")]]
  }

  return Object.entries(target)
    .filter(([key]) => !targetDisplayKeys.has(key))
    .map(([key, value]) => {
      if (key === "courseId" && target.courseName) return [courseLabel, String(target.courseName)]
      if (key === "sessionId" && sessionLabel)
        return [text(locale, "點名", "Roll call"), sessionLabel]
      if (key === "userId" && userDisplay) return [text(locale, "使用者", "User"), userDisplay]
      if (key === "studentId" && studentDisplay) return [studentLabel, studentDisplay]
      return [labelFor(targetLabels, key, locale) ?? key, formatValue(key, value, locale)]
    })
}

export interface AuditChangeEntry {
  key: string
  label: string
  oldValue: string
  newValue: string
}

export function auditChangeEntries(
  log: AuditLogRow,
  locale: Locale = DEFAULT_LOCALE
): AuditChangeEntry[] {
  const oldValue = objectValue(log.oldValue) ?? {}
  const newValue = objectValue(log.newValue) ?? {}
  const oldRecordMissing = !objectValue(log.oldValue)
  const allKeys = Array.from(new Set([...Object.keys(oldValue), ...Object.keys(newValue)]))
  const keys =
    log.eventType === "manual_attendance_override"
      ? ["status", "attendedAt", "isManual"].filter((key) => allKeys.includes(key))
      : allKeys

  return keys
    .filter((key) => !sameValue(oldValue[key], newValue[key]))
    .map((key) => ({
      key,
      label: labelFor(valueLabels, key, locale) ?? labelFor(targetLabels, key, locale) ?? key,
      oldValue:
        oldRecordMissing && key === "status"
          ? text(locale, "尚無紀錄", "No record yet")
          : formatValue(key, oldValue[key], locale),
      newValue: formatValue(key, newValue[key], locale)
    }))
}
