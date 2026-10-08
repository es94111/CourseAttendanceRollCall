import type { ErrorEventCode, ErrorSeverity } from "@/types"

// 穩定的錯誤代碼目錄，設計方式參考主流 API（Stripe／AWS／Google）錯誤代碼：
// 每個代碼對應固定的嚴重性、給管理員看的分類名稱，以及學生畫面上的後備簡短說明
// （呼叫端若提供更貼切的訊息，一律以呼叫端訊息為準，此處僅作為沒有客製訊息時的後備）。
// 新增代碼時，請同步在 prisma/schema.prisma 的 ErrorEventCode enum 新增對應值並建立 migration。
interface ErrorCodeMeta {
  /** 管理後台「錯誤紀錄」頁面顯示的中文分類名稱 */
  label: string
  severity: ErrorSeverity
  /** 學生畫面上代碼旁的通用簡短說明（後備用） */
  studentHint: string
}

export const ERROR_CODE_META: Record<ErrorEventCode, ErrorCodeMeta> = {
  VALIDATION_ERROR: {
    label: "資料格式錯誤",
    severity: "warning",
    studentHint: "提交的資料格式不正確"
  },
  UNSUPPORTED_MEDIA_TYPE: {
    label: "請求格式不支援",
    severity: "warning",
    studentHint: "請求格式不受支援"
  },
  PAYLOAD_TOO_LARGE: {
    label: "資料超過大小限制",
    severity: "warning",
    studentHint: "提交的資料過大"
  },
  AUTH_REQUIRED: { label: "需要登入", severity: "info", studentHint: "請先登入後再試一次" },
  FORBIDDEN: { label: "權限不足", severity: "warning", studentHint: "沒有權限執行此操作" },
  ORIGIN_UNTRUSTED: {
    label: "請求來源不可信",
    severity: "warning",
    studentHint: "請求來源驗證失敗"
  },
  CONNECTION_BLOCKED: {
    label: "連線遭封鎖",
    severity: "warning",
    studentHint: "此連線來源已被系統封鎖"
  },
  ACCOUNT_MISMATCH: {
    label: "帳號連結異常",
    severity: "warning",
    studentHint: "Google 帳號連結異常"
  },
  DOMAIN_NOT_ALLOWED: {
    label: "網域不被允許",
    severity: "warning",
    studentHint: "此 Google 網域不被允許登入"
  },
  TURNSTILE_FAILED: {
    label: "機器人驗證失敗",
    severity: "warning",
    studentHint: "機器人驗證未通過"
  },
  SESSION_NOT_FOUND: {
    label: "點名場次不存在",
    severity: "warning",
    studentHint: "找不到此點名場次"
  },
  SESSION_CLOSED: { label: "點名已關閉", severity: "info", studentHint: "此點名場次已關閉" },
  TOKEN_INVALID: { label: "QR Code 已失效", severity: "info", studentHint: "QR Code 已失效或逾期" },
  GOOGLE_EMAIL_MISSING: {
    label: "Google 帳號缺少 Email",
    severity: "warning",
    studentHint: "Google 帳號缺少 Email"
  },
  STUDENT_NOT_LINKED: {
    label: "尚未綁定學生資料",
    severity: "warning",
    studentHint: "帳號尚未綁定學生資料"
  },
  STUDENT_ACCOUNT_MISMATCH: {
    label: "學生資料不一致",
    severity: "warning",
    studentHint: "Google 帳號與學生資料不一致"
  },
  STUDENT_ALREADY_BOUND: {
    label: "學生資料已被綁定",
    severity: "warning",
    studentHint: "學生資料已綁定其他帳號"
  },
  NOT_ENROLLED: { label: "未選修此課程", severity: "warning", studentHint: "未選修此課程" },
  IP_SHARE_LIMIT_EXCEEDED: {
    label: "同連線點名已達上限",
    severity: "warning",
    studentHint: "此連線點名人數已達上限"
  },
  NOT_FOUND: { label: "找不到資源", severity: "warning", studentHint: "找不到此資源" },
  CONFLICT: { label: "資料狀態衝突", severity: "warning", studentHint: "目前狀態不允許此操作" },
  RATE_LIMITED: {
    label: "請求過於頻繁",
    severity: "warning",
    studentHint: "請求過於頻繁，請稍後再試"
  },
  INTERNAL_ERROR: {
    label: "系統內部錯誤",
    severity: "critical",
    studentHint: "系統發生未預期的錯誤"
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

export function errorCodeLabel(code: string) {
  return ERROR_CODE_META[code as ErrorEventCode]?.label ?? code
}

export function errorCodeSeverity(code: string): ErrorSeverity {
  return ERROR_CODE_META[code as ErrorEventCode]?.severity ?? "error"
}

export function errorCodeStudentHint(code: string) {
  return ERROR_CODE_META[code as ErrorEventCode]?.studentHint ?? "發生未預期的錯誤"
}
