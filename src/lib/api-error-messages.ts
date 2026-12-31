import { errorCodeStudentHint, isErrorCode } from "@/lib/error-codes"
import type { Locale, LocalizedText } from "@/lib/i18n"

// 伺服器端一律以中文記錄並回傳訊息（錯誤紀錄可穩定查詢），英文介面再由前端依此對照表翻譯。
// 新增或修改 API 回應的中文訊息時，請同步更新此表；tests/unit/lib/api-error-messages.test.ts
// 會掃描原始碼，確保每則字面訊息都有英文對照。
export const API_MESSAGES_EN: Record<string, string> = {
  本堂代開已結束或已收回: "This assignment ended or was revoked.",
  此課程已在點名: "This course already has an active roll call.",
  僅限管理員委託代開: "Only an administrator can delegate roll call.",
  "請填寫另一位已登入過本站的 Google 帳號":
    "Enter another Google account that has signed in here before.",
  請先收回原有委託: "Please revoke the previous assignment first.",
  // 共用請求與權限
  資料格式錯誤: "Invalid data format",
  請求來源驗證失敗: "Request origin verification failed",
  請先登入: "Please sign in first",
  權限不足: "Insufficient permissions",
  未授權: "Unauthorized",
  伺服器內部錯誤: "Internal server error",
  "Content-Length 格式錯誤": "Invalid Content-Length header",
  "Content-Type 必須為 application/json": "Content-Type must be application/json",
  "Content-Type 必須為 multipart/form-data": "Content-Type must be multipart/form-data",
  "上傳檔案時必須提供 Content-Length": "Content-Length is required when uploading files",

  // 連線限制
  "此連線來源已被封鎖，請聯絡課程管理員":
    "This connection source has been blocked. Please contact the course administrator",
  "此連線來源已被系統封鎖，請聯絡課程管理員":
    "This connection source has been blocked by the system. Please contact the course administrator",
  "此連線來源不允許點名，請聯絡課程管理員":
    "Check-in is not allowed from this connection source. Please contact the course administrator",
  此連線來源已被封鎖: "This connection source has been blocked",
  此連線來源不在允許清單內: "This connection source is not on the allow list",
  "無法識別此連線的來源 IP，無法套用連線來源規則，請檢查 TRUSTED_PROXY_MODE 與反向代理設定":
    "The source IP of this connection could not be identified, so connection rules cannot be applied. Check TRUSTED_PROXY_MODE and the reverse proxy settings",
  連線規則格式錯誤: "Invalid connection rule format",
  "IP 格式不正確，請輸入單一 IP 或 CIDR 網段，例如 203.0.113.10 或 173.245.48.0/20":
    "Invalid IP format. Enter a single IP or a CIDR range, e.g. 203.0.113.10 or 173.245.48.0/20",
  "ASN 格式不正確，請輸入 AS 編號，例如 AS15169 或 15169":
    "Invalid ASN format. Enter an AS number, e.g. AS15169 or 15169",
  "國家代碼需為 2 碼，例如 TW、JP、US": "Country codes must be 2 letters, e.g. TW, JP, US",
  "儲存後將鎖住自己（你的 Email 網域不在清單內），請先把自己的網域加入或保留空清單。":
    "Saving would lock you out (your email domain is not on the list). Add your own domain first or keep the list empty.",

  // 點名
  "點名 Session 不存在": "Roll-call session not found",
  "點名 Session 不存在或已作廢": "Roll-call session not found or voided",
  "Session 已關閉": "This session is closed",
  "點名連結已失效，請重新掃描最新的 QR Code":
    "This check-in link has expired. Please scan the latest QR code",
  "此連線已為多位學生簽到，請改由本人裝置完成點名":
    "This connection has already been used to check in several students. Please check in on your own device",
  "Google 帳號缺少 Email，無法點名":
    "Your Google account has no email address, so you cannot check in",
  "Google 帳號尚未綁定學生資料，請聯絡課程管理員":
    "Your Google account is not linked to a student record. Please contact the course administrator",
  "Google 帳號與學生資料不一致，請聯絡課程管理員":
    "Your Google account does not match the student record. Please contact the course administrator",
  "學生資料已綁定其他帳號，請聯絡課程管理員":
    "This student record is linked to another account. Please contact the course administrator",
  學生未選修此課程: "The student is not enrolled in this course",
  點名成功: "Checked in successfully",
  已完成點名: "Check-in complete",
  "點名請求過於頻繁，請稍候再試":
    "Check-in requests are too frequent. Please wait a moment and try again",
  "請求過於頻繁，請稍候再試": "Requests are too frequent. Please wait a moment and try again",

  // 點名 Session 管理
  "此課程已有進行中的 Session": "This course already has an active session",
  "此課程已有其他進行中的 Session": "This course already has another active session",
  "此課程已封存，無法重新開啟 Session":
    "This course is archived, so the session cannot be reopened",
  "此 Session 已在進行中": "This session is already active",
  "已作廢的 Session 無法重新開啟": "A voided session cannot be reopened",
  "已作廢的 Session 無法變更狀態": "The status of a voided session cannot be changed",
  "進行中的 Session 需先關閉後才能作廢": "Close the active session before voiding it",
  "只能修改進行中的 Session": "Only active sessions can be modified",
  找不到課次: "Session not found",
  "課次仍在進行中，結束後才能同步完整課次資料":
    "The session is still in progress. Full session data can be synced after it ends",
  "新增補登需要 sessionId 與 studentId": "A manual record requires sessionId and studentId",
  點名已關閉: "Roll call closed",
  點名已重新開啟: "Roll call reopened",
  "Session 已作廢": "Session voided",
  請假記錄已新增: "Leave record added",

  // 課程與學生
  課程不存在: "Course not found",
  找不到課程: "Course not found",
  課程不存在或已封存: "Course not found or archived",
  課程已刪除: "Course deleted",
  課程已封存: "Course archived",
  學生不存在: "Student not found",
  學生已在此課程中: "The student is already in this course",
  學生已加入課程: "Student added to the course",
  學生已從課程移除: "Student removed from the course",
  學生已刪除: "Student deleted",
  學生個人資料已刪除: "Student personal data deleted",
  "學號或 Google Email 已存在": "Student ID or Google email already exists",
  "學生匯入部分列寫入失敗（學號或 Google Email 已存在）":
    "Some student import rows failed to save (student ID or Google email already exists)",
  新增學生需要姓名: "A name is required to add a student",
  需二次確認刪除學生: "Please confirm deleting the student",
  需二次確認刪除個資: "Please confirm deleting the personal data",
  不可透過學生資料刪除自己的管理員帳號:
    "You cannot delete your own administrator account through student data",
  不可透過刪除學生刪除自己的管理員帳號:
    "You cannot delete your own administrator account by deleting a student",
  "請上傳 CSV 檔案": "Please upload a CSV file",
  姓名為必填: "Name is required",
  "CSV 檔案內含重複資料": "The CSV file contains duplicate rows",

  // 匯出與統計
  "需確認 PII 匯出警告": "Please confirm the PII export warning",
  "匯出格數超過 30,000，請縮小日期範圍":
    "The export exceeds 30,000 cells. Please narrow the date range",
  請提供開始日期與結束日期: "Please provide a start date and an end date",
  日期格式錯誤: "Invalid date format",

  // 使用者
  使用者不存在: "User not found",
  不可刪除自己: "You cannot delete yourself",
  不可修改自身角色: "You cannot change your own role",
  "系統至少需保留 1 位管理員，無法刪除":
    "At least one administrator must remain, so this cannot be deleted",
  使用者已刪除: "User deleted",
  "已撤銷該使用者的全部 Session": "All sessions of this user have been revoked",
  角色已更新: "Role updated",
  僅可設定一般使用者的權限: "Permissions can only be configured for standard users",
  "學生綁定的帳號為工作人員帳號，僅管理員可刪除":
    "The account linked to this student is a staff account; only administrators can delete it",
  "搜尋過於頻繁，請稍後再試": "Too many searches. Please try again later",
  "請輸入 1 到 64 個字的姓名或學號": "Enter a name or student ID between 1 and 64 characters",
  "請輸入 2 到 64 個字的姓名或學號": "Enter a name or student ID between 2 and 64 characters",
  "此學生在你無權存取的課程仍有選課或出席紀錄，請由管理員修改":
    "This student still has enrollments or attendance records in courses you cannot access; ask an administrator to edit them",
  "此學生在你無權存取的課程仍有選課或出席紀錄，請由管理員處理":
    "This student still has enrollments or attendance records in courses you cannot access; ask an administrator to handle this",
  權限已更新: "Permissions updated",
  "課程 ID 過長": "Course ID is too long",
  課程數量過多: "Too many courses",

  // 紀錄保存
  紀錄清理尚未設定: "Log cleanup is not configured",
  "紀錄清理失敗，請檢查資料庫與排程狀態":
    "Log cleanup failed. Check the database and scheduler status",
  "登入驗證尚未設定，請聯絡課程管理員":
    "Sign-in verification is not configured. Please contact the course administrator",
  機器人驗證未通過: "Human verification failed",
  "機器人驗證已使用過，請重新完成驗證":
    "This verification has already been used. Please complete the verification again",
  "機器人驗證未通過，請重新完成驗證後再登入":
    "Human verification failed. Please complete the verification again and sign in",

  // Ragic
  "Ragic 尚未啟用": "Ragic is not enabled",
  "Ragic 未啟用": "Ragic is not enabled",
  "Ragic 同步尚未設定": "Ragic sync is not configured",
  "Ragic Sync Key 格式不正確": "Invalid Ragic sync key format",
  "Ragic 未啟用，沒有執行同步": "Ragic is not enabled, so no sync was run",
  "Ragic 連線成功": "Connected to Ragic",
  "Ragic 同步失敗": "Ragic sync failed",
  "Ragic 立即同步完成": "Ragic sync run complete",
  目前沒有待同步資料: "Nothing is waiting to sync",
  "Ragic 同步工作已加入佇列": "Ragic sync jobs have been queued",
  "RAGIC_BASE_URL 不是有效網址": "RAGIC_BASE_URL is not a valid URL",
  "RAGIC_BASE_URL 必須使用 HTTPS": "RAGIC_BASE_URL must use HTTPS",
  "RAGIC_BASE_URL 不可包含帳密": "RAGIC_BASE_URL must not contain credentials",
  "RAGIC_BASE_URL 必須是 Ragic 官方網域": "RAGIC_BASE_URL must be an official Ragic domain",
  "RAGIC_BASE_URL 只能包含官方主機，不可包含路徑或查詢參數":
    "RAGIC_BASE_URL may contain only the official host, without a path or query string",
  "RAGIC_SHEET_INDEX 必須是正整數": "RAGIC_SHEET_INDEX must be a positive integer",
  "Ragic Field ID 必須是正整數": "Ragic field IDs must be positive integers",
  "Ragic 帳號或資料夾名稱不可包含 . 或 .. 路徑段":
    "Ragic account and folder names must not contain . or .. path segments",
  "Ragic Sync Key 對應到多筆資料，請先清理重複紀錄":
    "The Ragic sync key matches multiple records. Remove the duplicates first",
  "Ragic 建立紀錄成功，但未取得紀錄 ID":
    "The Ragic record was created, but no record ID was returned",
  "Ragic 同步資料缺少日期或同步時間": "Ragic sync data is missing the date or sync time",
  "找不到 Ragic 同步所需的課次或學生資料":
    "The session or student data required for Ragic sync could not be found",
  課次缺少有效日期: "The session has no valid date",
  "同步工作逾時，已標記為可重試": "The sync job timed out and has been marked for retry",

  // 資料驗證（zod）
  課程名稱必填: "Course name is required",
  課程名稱過長: "Course name is too long",
  "開始時間格式需為 HH:MM": "Start time must use the HH:MM format",
  "結束時間格式需為 HH:MM": "End time must use the HH:MM format",
  結束時間必須晚於開始時間: "End time must be later than the start time",
  學號過長: "Student ID is too long",
  姓名必填: "Name is required",
  姓名過長: "Name is too long",
  "Google Email 過長": "Google email is too long",
  "Google Email 格式不符": "Invalid Google email format",
  "Token 過長": "Token is too long",
  "Session ID 過長": "Session ID is too long",
  "學生 ID 過長": "Student record ID is too long",
  原因過長: "Reason is too long",
  網域過長: "Domain is too long",
  備註過長: "Note is too long",
  網域規則數量過多: "Too many domain rules",
  規則值過長: "Rule value is too long",
  連線規則數量過多: "Too many connection rules",
  開始日期格式錯誤: "Invalid start date format",
  結束日期格式錯誤: "Invalid end date format",
  "請提供 Session ID": "Please provide a session ID",
  "請提供 Course ID": "Please provide a course ID",
  指定日期範圍需要開始日期與結束日期: "A date range requires both a start date and an end date",
  結束日期不可早於開始日期: "The end date cannot be earlier than the start date"
}

const API_MESSAGE_PATTERNS_EN: Array<[RegExp, (match: RegExpMatchArray) => string]> = [
  [/^網域格式不正確：(.+)$/s, (match) => `Invalid domain format: ${match[1]}`],
  [/^CSV 檔案過大（上限 (.+) MB）$/, (match) => `The CSV file is too large (limit ${match[1]} MB)`],
  [/^CSV 列數超過上限（(.+)）$/, (match) => `The CSV file exceeds the row limit (${match[1]})`],
  [/^JSON 資料不得超過 (\d+) bytes$/, (match) => `JSON data must not exceed ${match[1]} bytes`],
  [/^上傳資料不得超過 (\d+) bytes$/, (match) => `Uploads must not exceed ${match[1]} bytes`],
  [/^Ragic 設定缺少：(.+)$/s, (match) => `Missing Ragic settings: ${match[1]}`],
  [/^Ragic API (\d+): 請求失敗$/, (match) => `Ragic API ${match[1]}: Request failed`],
  [
    /^此連線來源符合封鎖規則：國家 (.+)$/s,
    (match) => `This connection source matches a block rule: country ${match[1]}`
  ],
  [
    /^此連線來源符合封鎖規則：(ASN|IP) (.+)$/s,
    (match) => `This connection source matches a block rule: ${match[1]} ${match[2]}`
  ],
  [
    /^稽核紀錄寫入失敗（已嘗試 (\d+) 次）$/,
    (match) => `Failed to write the audit log (${match[1]} attempts)`
  ]
]

const HAN_CHARACTER = /\p{Script=Han}/u

/** 將伺服器回傳的中文訊息翻成英文；找不到對照時回傳 null。 */
export function translateApiMessage(message: string): string | null {
  const exact = API_MESSAGES_EN[message]
  if (exact) return exact
  for (const [pattern, format] of API_MESSAGE_PATTERNS_EN) {
    const match = message.match(pattern)
    if (match) return format(match)
  }
  return null
}

/** 依語系顯示伺服器訊息；英文介面不會顯示未翻譯的中文訊息。 */
export function localizeServerMessage(
  message: string | null | undefined,
  locale: Locale,
  fallback: LocalizedText
) {
  if (!message) return locale === "en" ? fallback.en : fallback.zh
  if (locale !== "en") return message
  if (!HAN_CHARACTER.test(message)) return message
  return translateApiMessage(message) ?? fallback.en
}

/**
 * 依序取 API 回應的 error、message 欄位顯示錯誤。英文介面的後備順序：
 * 完整訊息對照 → 動態訊息規則 → 錯誤代碼的英文提示 → 呼叫端提供的英文後備文字。
 */
export function localizeApiError(body: unknown, locale: Locale, fallback: LocalizedText) {
  const payload =
    body && typeof body === "object"
      ? (body as { error?: unknown; message?: unknown; code?: unknown })
      : {}
  const message =
    typeof payload.error === "string" && payload.error
      ? payload.error
      : typeof payload.message === "string" && payload.message
        ? payload.message
        : null
  if (locale !== "en") return message ?? fallback.zh
  if (message) {
    if (!HAN_CHARACTER.test(message)) return message
    const translated = translateApiMessage(message)
    if (translated) return translated
  }
  if (isErrorCode(payload.code)) return errorCodeStudentHint(payload.code, "en")
  return fallback.en
}
