import { errorCodeSeverity } from "@/lib/error-codes"
import { logger } from "@/lib/logger"
import { prisma } from "@/lib/prisma"
import { createRateLimiter } from "@/lib/rate-limit"
import type { ErrorEventCode } from "@/types"

// 補充用的錯誤情境資料。所有欄位皆選填——呼叫端只需提供當下已知的資訊即可，
// 例如尚未解析出學生身份時可省略 studentId，稍後解析出來後再補上。
export interface ErrorEventContext {
  path?: string | null
  method?: string | null
  courseId?: string | null
  sessionId?: string | null
  studentId?: string | null
  userId?: string | null
  userEmail?: string | null
  ipAddress?: string | null
  ipCountry?: string | null
  userAgent?: string | null
  /** 任意補充資訊（例如命中的連線封鎖規則、QR Code 有效秒數），存成 JSON 供管理後台展開查看。 */
  detail?: Record<string, unknown> | null
}

export interface RecordErrorEventInput extends ErrorEventContext {
  code: ErrorEventCode
  httpStatus: number
  message: string
}

// 未登入就能觸發的錯誤（401、來源驗證失敗、連線封鎖、找不到場次…）每筆都會寫入
// 資料庫並保留 90 天；若不設上限，任何人只要持續送出會失敗的請求就能灌大資料表。
// 無法歸屬到登入帳號的事件因此依「錯誤代碼」共用每分鐘預算，超過即略過不寫。
// 已登入帳號的事件（帶 userId）可追溯到人，且受各端點自身的限流約束，不在此限。
// 預算刻意放寬到足以涵蓋整班學生同時遇到同一種錯誤的正常尖峰。
const ANONYMOUS_EVENT_BUDGET = { limit: 120, windowMs: 60_000 }
const anonymousEventLimiter = createRateLimiter(1_000)
// 略過時只在每個視窗留下一行檔案日誌，避免告警本身變成另一個洪水。
const throttleNoticeLimiter = createRateLimiter(1_000)

// 僅供測試重置狀態，正式流程不應呼叫。
export function resetErrorEventThrottle() {
  anonymousEventLimiter.reset()
  throttleNoticeLimiter.reset()
}

function isOverAnonymousBudget(input: RecordErrorEventInput) {
  if (input.userId) return false
  if (anonymousEventLimiter.check(input.code, ANONYMOUS_EVENT_BUDGET).allowed) return false
  if (throttleNoticeLimiter.check(input.code, { ...ANONYMOUS_EVENT_BUDGET, limit: 1 }).allowed) {
    logger.warn("error_event_throttled", {
      code: input.code,
      limit: ANONYMOUS_EVENT_BUDGET.limit,
      windowSeconds: ANONYMOUS_EVENT_BUDGET.windowMs / 1000
    })
  }
  return true
}

/**
 * 將一筆錯誤事件寫入資料庫，供管理後台「錯誤紀錄」頁面查詢。
 * 刻意吞下所有寫入失敗（只記錄到 winston），確保記錄錯誤事件本身的問題
 * 永遠不會讓原本要回應給使用者的錯誤訊息中斷或變成 500。
 */
export async function recordErrorEvent(input: RecordErrorEventInput): Promise<void> {
  if (isOverAnonymousBudget(input)) return
  try {
    await prisma.errorEvent.create({
      data: {
        code: input.code,
        severity: errorCodeSeverity(input.code),
        httpStatus: input.httpStatus,
        message: input.message,
        path: input.path ?? null,
        method: input.method ?? null,
        courseId: input.courseId ?? null,
        sessionId: input.sessionId ?? null,
        studentId: input.studentId ?? null,
        userId: input.userId ?? null,
        userEmail: input.userEmail ?? null,
        ipAddress: input.ipAddress ?? null,
        ipCountry: input.ipCountry ?? null,
        userAgent: input.userAgent ?? null,
        context: input.detail ? (input.detail as object) : undefined
      }
    })
  } catch (cause) {
    logger.error("error_event_log_failed", {
      error: cause instanceof Error ? cause.message : String(cause),
      code: input.code
    })
  }
}
