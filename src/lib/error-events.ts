import { errorCodeSeverity } from "@/lib/error-codes"
import { logger } from "@/lib/logger"
import { prisma } from "@/lib/prisma"
import { createRateLimiter, type RateLimitOptions } from "@/lib/rate-limit"
import { sourceNetworkKey } from "@/lib/request-ip"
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

// 每個錯誤回應都會寫一筆 ErrorEvent 並保留 90 天。若不設上限，任何人只要持續送出
// 會失敗的請求（未登入即可觸發的 401／來源驗證失敗／連線封鎖，或登入後被限流的
// 重複請求）就能灌大資料表。因此每筆事件寫入前都要通過預算，超過即略過不寫：
//
// - 帶登入帳號（userId）的事件：每個帳號、每種錯誤代碼各自計算。單一帳號重複觸發
//   同一種錯誤不會無限寫入，也不會佔用其他帳號或未登入流量的額度。
// - 不帶帳號的事件：依「錯誤種類」（代碼＋訊息）共用預算。多數呼叫端並不會附上
//   userId（例如資料格式驗證失敗），所以不能把「沒有 userId」當成「未登入」；以訊息
//   區分種類後，未登入就能觸發的錯誤用盡自己的額度，不會連帶吃掉其他流程的紀錄。
// - 不帶帳號但帶來源 IP 的事件再多一層「每個來源」上限，單一來源重複觸發不會獨佔
//   該種類的共用額度。
//
// 上限刻意放寬到足以涵蓋整班學生同時遇到同一種錯誤的正常尖峰。計數只存在單一程序
// 的記憶體中，多副本部署時各副本獨立計算。
const WINDOW_MS = 60_000
const ACCOUNT_EVENT_BUDGET: RateLimitOptions = { limit: 30, windowMs: WINDOW_MS }
const SOURCE_EVENT_BUDGET: RateLimitOptions = { limit: 20, windowMs: WINDOW_MS }
const KIND_EVENT_BUDGET: RateLimitOptions = { limit: 120, windowMs: WINDOW_MS }

// 各層使用各自的 key 表：其中一層被大量不同的 key 塞滿時，不會連帶讓其他層失效。
const accountEventLimiter = createRateLimiter(10_000)
const sourceEventLimiter = createRateLimiter(5_000)
const kindEventLimiter = createRateLimiter(2_000)
// 略過時每個視窗只留一行檔案日誌，避免告警本身變成另一個洪水。
const throttleNoticeLimiter = createRateLimiter(2_000)

// 僅供測試重置狀態，正式流程不應呼叫。
export function resetErrorEventThrottle() {
  accountEventLimiter.reset()
  sourceEventLimiter.reset()
  kindEventLimiter.reset()
  throttleNoticeLimiter.reset()
}

type ThrottleScope = "account" | "source" | "kind"

// 訊息中的數字（列號、大小上限…）不代表不同的錯誤種類，先正規化再當成 key。
function errorKindKey(input: RecordErrorEventInput) {
  return `${input.code}|${input.message.replace(/\d+/g, "#").slice(0, 120)}`
}

function throttledScope(
  input: RecordErrorEventInput
): { scope: ThrottleScope; key: string } | null {
  if (input.userId) {
    const key = `${input.userId}|${input.code}`
    return accountEventLimiter.check(key, ACCOUNT_EVENT_BUDGET).allowed
      ? null
      : { scope: "account", key }
  }

  const kindKey = errorKindKey(input)
  const sourceKey = input.ipAddress ? `${sourceNetworkKey(input.ipAddress)}|${input.code}` : null
  // 來源層先以 peek 查詢：種類層拒絕時不會白白耗掉來源的額度；來源 key 表被大量
  // 不同來源塞滿（full）時略過這一層，只靠種類層的共用上限把關。
  const sourceState = sourceKey ? sourceEventLimiter.peek(sourceKey, SOURCE_EVENT_BUDGET) : "full"
  if (sourceKey && sourceState === "limited") return { scope: "source", key: sourceKey }
  if (!kindEventLimiter.check(kindKey, KIND_EVENT_BUDGET).allowed) {
    return { scope: "kind", key: kindKey }
  }
  if (sourceKey && sourceState === "allowed") {
    sourceEventLimiter.check(sourceKey, SOURCE_EVENT_BUDGET)
  }
  return null
}

const BUDGET_BY_SCOPE: Record<ThrottleScope, RateLimitOptions> = {
  account: ACCOUNT_EVENT_BUDGET,
  source: SOURCE_EVENT_BUDGET,
  kind: KIND_EVENT_BUDGET
}

function isOverBudget(input: RecordErrorEventInput) {
  const throttled = throttledScope(input)
  if (!throttled) return false
  const noticeKey = `${throttled.scope}|${throttled.key}`
  if (throttleNoticeLimiter.check(noticeKey, { limit: 1, windowMs: WINDOW_MS }).allowed) {
    // 附上第一筆被略過事件的情境，讓管理員能從檔案日誌看出是誰、在哪裡被節流。
    logger.warn("error_event_throttled", {
      code: input.code,
      scope: throttled.scope,
      limit: BUDGET_BY_SCOPE[throttled.scope].limit,
      windowSeconds: WINDOW_MS / 1000,
      message: input.message,
      path: input.path ?? null,
      method: input.method ?? null,
      userId: input.userId ?? null,
      userEmail: input.userEmail ?? null,
      ipAddress: input.ipAddress ?? null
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
  if (isOverBudget(input)) return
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
