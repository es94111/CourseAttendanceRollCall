import type { Locale } from "@/lib/i18n"
import type { ErrorEventCode, ErrorSeverity } from "@/types"

// 穩定的錯誤代碼目錄，設計方式參考主流 API（Stripe／AWS／Google）錯誤代碼：
// 每個代碼對應固定的嚴重性、給管理員看的分類名稱，以及學生畫面上的後備簡短說明
// （呼叫端若提供更貼切的訊息，一律以呼叫端訊息為準，此處僅作為沒有客製訊息時的後備）。
// 新增代碼時，請同步在 prisma/schema.prisma 的 ErrorEventCode enum 新增對應值並建立 migration。
interface ErrorCodeMeta {
  /** 管理後台「錯誤紀錄」頁面顯示的中文分類名稱 */
  label: string
  /** 英文介面使用的分類名稱 */
  labelEn: string
  severity: ErrorSeverity
  /** 學生畫面上代碼旁的通用簡短說明（後備用） */
  studentHint: string
  /** 英文介面使用的簡短說明 */
  studentHintEn: string
}

export const ERROR_CODE_META: Record<ErrorEventCode, ErrorCodeMeta> = {
  VALIDATION_ERROR: {
    label: "資料格式錯誤",
    labelEn: "Invalid data format",
    severity: "warning",
    studentHint: "提交的資料格式不正確",
    studentHintEn: "The submitted data is invalid"
  },
  UNSUPPORTED_MEDIA_TYPE: {
    label: "請求格式不支援",
    labelEn: "Unsupported request format",
    severity: "warning",
    studentHint: "請求格式不受支援",
    studentHintEn: "The request format is not supported"
  },
  PAYLOAD_TOO_LARGE: {
    label: "資料超過大小限制",
    labelEn: "Payload exceeds size limit",
    severity: "warning",
    studentHint: "提交的資料過大",
    studentHintEn: "The submitted data is too large"
  },
  AUTH_REQUIRED: {
    label: "需要登入",
    labelEn: "Sign-in required",
    severity: "info",
    studentHint: "請先登入後再試一次",
    studentHintEn: "Please sign in and try again"
  },
  FORBIDDEN: {
    label: "權限不足",
    labelEn: "Insufficient permissions",
    severity: "warning",
    studentHint: "沒有權限執行此操作",
    studentHintEn: "You do not have permission to do this"
  },
  ORIGIN_UNTRUSTED: {
    label: "請求來源不可信",
    labelEn: "Untrusted request origin",
    severity: "warning",
    studentHint: "請求來源驗證失敗",
    studentHintEn: "Request origin verification failed"
  },
  CONNECTION_BLOCKED: {
    label: "連線遭封鎖",
    labelEn: "Connection blocked",
    severity: "warning",
    studentHint: "此連線來源已被系統封鎖",
    studentHintEn: "This connection source has been blocked"
  },
  ACCOUNT_MISMATCH: {
    label: "帳號連結異常",
    labelEn: "Account link issue",
    severity: "warning",
    studentHint: "Google 帳號連結異常",
    studentHintEn: "There is a problem with the Google account link"
  },
  DOMAIN_NOT_ALLOWED: {
    label: "網域不被允許",
    labelEn: "Domain not allowed",
    severity: "warning",
    studentHint: "此 Google 網域不被允許登入",
    studentHintEn: "This Google domain is not allowed to sign in"
  },
  TURNSTILE_FAILED: {
    label: "機器人驗證失敗",
    labelEn: "Bot verification failed",
    severity: "warning",
    studentHint: "機器人驗證未通過",
    studentHintEn: "Bot verification did not pass"
  },
  SESSION_NOT_FOUND: {
    label: "點名場次不存在",
    labelEn: "Roll-call session not found",
    severity: "warning",
    studentHint: "找不到此點名場次",
    studentHintEn: "This roll-call session could not be found"
  },
  SESSION_CLOSED: {
    label: "點名已關閉",
    labelEn: "Roll call closed",
    severity: "info",
    studentHint: "此點名場次已關閉",
    studentHintEn: "This roll-call session is closed"
  },
  TOKEN_INVALID: {
    label: "QR Code 已失效",
    labelEn: "QR code expired",
    severity: "info",
    studentHint: "QR Code 已失效或逾期",
    studentHintEn: "The QR code is invalid or has expired"
  },
  GOOGLE_EMAIL_MISSING: {
    label: "Google 帳號缺少 Email",
    labelEn: "Google account missing email",
    severity: "warning",
    studentHint: "Google 帳號缺少 Email",
    studentHintEn: "The Google account has no email address"
  },
  STUDENT_NOT_LINKED: {
    label: "尚未綁定學生資料",
    labelEn: "Student record not linked",
    severity: "warning",
    studentHint: "帳號尚未綁定學生資料",
    studentHintEn: "This account is not linked to a student record"
  },
  STUDENT_ACCOUNT_MISMATCH: {
    label: "學生資料不一致",
    labelEn: "Student record mismatch",
    severity: "warning",
    studentHint: "Google 帳號與學生資料不一致",
    studentHintEn: "The Google account does not match the student record"
  },
  STUDENT_ALREADY_BOUND: {
    label: "學生資料已被綁定",
    labelEn: "Student record already linked",
    severity: "warning",
    studentHint: "學生資料已綁定其他帳號",
    studentHintEn: "The student record is linked to another account"
  },
  NOT_ENROLLED: {
    label: "未選修此課程",
    labelEn: "Not enrolled in course",
    severity: "warning",
    studentHint: "未選修此課程",
    studentHintEn: "You are not enrolled in this course"
  },
  IP_SHARE_LIMIT_EXCEEDED: {
    label: "同連線點名已達上限",
    labelEn: "Shared connection limit reached",
    severity: "warning",
    studentHint: "此連線點名人數已達上限",
    studentHintEn: "The check-in limit for this connection has been reached"
  },
  NOT_FOUND: {
    label: "找不到資源",
    labelEn: "Resource not found",
    severity: "warning",
    studentHint: "找不到此資源",
    studentHintEn: "This resource could not be found"
  },
  CONFLICT: {
    label: "資料狀態衝突",
    labelEn: "State conflict",
    severity: "warning",
    studentHint: "目前狀態不允許此操作",
    studentHintEn: "This action is not allowed in the current state"
  },
  RATE_LIMITED: {
    label: "請求過於頻繁",
    labelEn: "Too many requests",
    severity: "warning",
    studentHint: "請求過於頻繁，請稍後再試",
    studentHintEn: "Too many requests. Please try again later"
  },
  INTERNAL_ERROR: {
    label: "系統內部錯誤",
    labelEn: "Internal system error",
    severity: "critical",
    studentHint: "系統發生未預期的錯誤",
    studentHintEn: "An unexpected system error occurred"
  }
}

/** HTTP 狀態碼對應的預設錯誤代碼，供呼叫端未指定代碼時使用。 */
export function defaultCodeForStatus(status: number): ErrorEventCode {
  switch (status) {
    case 401:
      return "AUTH_REQUIRED"
    case 403:
      return "FORBIDDEN"
    case 404:
      return "NOT_FOUND"
    case 409:
      return "CONFLICT"
    case 411:
    case 413:
      return "PAYLOAD_TOO_LARGE"
    case 415:
      return "UNSUPPORTED_MEDIA_TYPE"
    case 429:
      return "RATE_LIMITED"
    case 500:
      return "INTERNAL_ERROR"
    default:
      return "VALIDATION_ERROR"
  }
}

export function isErrorCode(code: unknown): code is ErrorEventCode {
  return typeof code === "string" && Object.hasOwn(ERROR_CODE_META, code)
}

export function errorCodeLabel(code: string, locale: Locale = "zh-Hant") {
  if (!isErrorCode(code)) return code
  const meta = ERROR_CODE_META[code]
  return locale === "en" ? meta.labelEn : meta.label
}

export function errorCodeSeverity(code: string): ErrorSeverity {
  return isErrorCode(code) ? ERROR_CODE_META[code].severity : "error"
}

export function errorCodeStudentHint(code: string, locale: Locale = "zh-Hant") {
  if (!isErrorCode(code)) {
    return locale === "en" ? "An unexpected error occurred" : "發生未預期的錯誤"
  }
  const meta = ERROR_CODE_META[code]
  return locale === "en" ? meta.studentHintEn : meta.studentHint
}
