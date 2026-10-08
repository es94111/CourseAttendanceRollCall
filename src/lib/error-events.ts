import { errorCodeSeverity } from "@/lib/error-codes"
import { logger } from "@/lib/logger"
import { prisma } from "@/lib/prisma"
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

/**
 * 將一筆錯誤事件寫入資料庫，供管理後台「錯誤紀錄」頁面查詢。
 * 刻意吞下所有寫入失敗（只記錄到 winston），確保記錄錯誤事件本身的問題
 * 永遠不會讓原本要回應給使用者的錯誤訊息中斷或變成 500。
 */
export async function recordErrorEvent(input: RecordErrorEventInput): Promise<void> {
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
