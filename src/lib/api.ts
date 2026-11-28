import { headers } from "next/headers"
import { NextResponse } from "next/server"
import { ZodError, type ZodSchema } from "zod"
import { auth } from "@/lib/auth"
import { checkConnectionAccess } from "@/lib/connection-access"
import { defaultCodeForStatus } from "@/lib/error-codes"
import { type ErrorEventContext, recordErrorEvent } from "@/lib/error-events"
import { logger } from "@/lib/logger"
import {
  hasTrustedRequestOrigin,
  RequestSecurityError,
  readBoundedJsonBody
} from "@/lib/request-security"
import type { ErrorEventCode } from "@/types"

export function json(data: unknown, init?: ResponseInit) {
  return NextResponse.json(data, init)
}

export type ErrorOptions = ErrorEventContext & { code?: ErrorEventCode }

export class ApiRouteError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly options?: ErrorOptions
  ) {
    super(message)
    this.name = "ApiRouteError"
  }
}

/**
 * 回應錯誤給呼叫端，並同步（不等待）記錄一筆 ErrorEvent 供管理後台「錯誤紀錄」
 * 頁面查詢。未指定 code 時依 HTTP 狀態碼套用預設代碼，確保每個錯誤回應都帶有
 * 穩定可查詢的代碼——學生畫面可顯示此代碼，管理員可依代碼／情境篩選原因。
 */
export function error(message: string, status = 400, options?: ErrorOptions) {
  const code = options?.code ?? defaultCodeForStatus(status)
  void recordErrorEvent({ ...options, code, httpStatus: status, message })
  return NextResponse.json({ error: message, code }, { status })
}

export async function requireUser() {
  const requestHeaders = await headers()
  if (!hasTrustedRequestOrigin(requestHeaders)) {
    return {
      response: error("請求來源驗證失敗", 403, { code: "ORIGIN_UNTRUSTED" }) as NextResponse
    }
  }
  const access = await checkConnectionAccess(requestHeaders)
  if (!access.allowed)
    // 對學生／外部呼叫端只回傳固定的通用訊息——access.reason 可能包含環境變數名稱
    // （如 TRUSTED_PROXY_MODE）或命中的封鎖規則內容（IP／ASN／國家），只放進
    // detail 供管理員在「錯誤紀錄」查看，不可直接顯示給使用者。
    return {
      response: error("此連線來源已被系統封鎖，請聯絡課程管理員", 403, {
        code: "CONNECTION_BLOCKED",
        ipAddress: access.identity.ipAddress,
        ipCountry: access.identity.ipCountry,
        userAgent: access.identity.userAgent,
        detail: { internalReason: access.reason }
      }) as NextResponse
    }
  const session = await auth()
  if (!session?.user?.id)
    return { response: error("請先登入", 401, { code: "AUTH_REQUIRED" }) as NextResponse }
  return { user: session.user }
}

export async function requireAdmin() {
  const result = await requireUser()
  if ("response" in result) return result
  if (result.user.role !== "admin")
    return {
      response: error("權限不足", 403, {
        code: "FORBIDDEN",
        userId: result.user.id,
        userEmail: result.user.email
      }) as NextResponse
    }
  return result
}

export async function parseJson<T>(request: Request, schema: ZodSchema<T>) {
  try {
    const body = await readBoundedJsonBody(request)
    return { data: schema.parse(body) }
  } catch (cause) {
    if (cause instanceof RequestSecurityError) {
      return { response: error(cause.message, cause.status) }
    }
    if (cause instanceof ZodError) {
      return {
        response: error(cause.issues[0]?.message ?? "資料格式錯誤", 400, {
          code: "VALIDATION_ERROR"
        })
      }
    }
    return { response: error("資料格式錯誤", 400, { code: "VALIDATION_ERROR" }) }
  }
}

export function handleRouteError(cause: unknown, context?: ErrorEventContext) {
  if (cause instanceof ApiRouteError) {
    return error(cause.message, cause.status, { ...context, ...cause.options })
  }
  const message = cause instanceof Error ? cause.message : String(cause)
  logger.error("api_error", { error: message })
  return error("伺服器內部錯誤", 500, {
    ...context,
    code: "INTERNAL_ERROR",
    detail: { ...context?.detail, internalMessage: message }
  })
}
