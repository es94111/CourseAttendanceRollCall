import { headers } from "next/headers"
import { NextResponse } from "next/server"
import { ZodError, type ZodSchema } from "zod"
import { auth } from "@/lib/auth"
import { checkConnectionAccess } from "@/lib/connection-access"
import { defaultCodeForStatus } from "@/lib/error-codes"
import { type ErrorEventContext, recordErrorEvent } from "@/lib/error-events"
import { logger } from "@/lib/logger"
import {
  canAccessCourse,
  loadStaffPermissionContext,
  type PermissionKey,
  type PermissionMap
} from "@/lib/permissions"
import { checkRateLimit } from "@/lib/rate-limit"
import { getClientIpMetadata } from "@/lib/request-ip"
import {
  hasTrustedRequestOrigin,
  RequestSecurityError,
  readBoundedJsonBody
} from "@/lib/request-security"
import type { ErrorEventCode, UserRole } from "@/types"

/** 敏感 API 回應一律不快取：json() 共用入口，GET 的個人資料／點名狀態
 * 不可被瀏覽器或中介快取留存。 */
export function json(data: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers)
  if (!headers.has("Cache-Control")) headers.set("Cache-Control", "no-store")
  return NextResponse.json(data, { ...init, headers })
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
  return NextResponse.json(
    { error: message, code },
    { status, headers: { "Cache-Control": "no-store" } }
  )
}

export async function requireUser(method?: string) {
  const requestHeaders = await headers()
  // Cookie 驗證請求要求來源證明（M3）：Origin 或 Sec-Fetch-Site 至少其一
  // 且可信，無任何來源標頭的請求拒絕，避免 CSRF 繞過。知道 HTTP 方法時
  // 傳入 method：狀態變更方法要求 Origin 存在且可信，僅有 Sec-Fetch-Site
  // 時拒絕（見 request-security.ts 的 method 區分）；安全方法（導覽型
  // GET 匯出／SSE）維持 Sec-Fetch-Site 放行，避免誤傷。
  if (!hasTrustedRequestOrigin(requestHeaders, { requireProvenance: true, method })) {
    // 附上來源：未登入即可觸發的錯誤才會受「每個來源」的錯誤紀錄額度約束。
    const clientIp = getClientIpMetadata(requestHeaders)
    return {
      response: error("請求來源驗證失敗", 403, {
        code: "ORIGIN_UNTRUSTED",
        ipAddress: clientIp.ipAddress,
        ipCountry: clientIp.ipCountry
      }) as NextResponse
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
  // 全站登入端點速率限制（M9）：每帳號每分鐘 600 次。點名等高敏感端點另有
  // 更嚴的專用上限（見 attendance route）。計數為單機記憶體，多副本部署時
  // 上限隨副本數放大，不取代反向代理／WAF 層級控管（見 rate-limit.ts）。
  const apiRate = checkRateLimit(`api:${session.user.id}`, {
    limit: 600,
    windowMs: 60 * 1000
  })
  if (!apiRate.allowed) {
    const response = error("請求過於頻繁，請稍候再試", 429, {
      code: "RATE_LIMITED",
      userId: session.user.id,
      userEmail: session.user.email
    })
    response.headers.set("Retry-After", String(apiRate.retryAfterSeconds))
    return { response }
  }
  return { user: session.user }
}

export async function requireAdmin(method?: string) {
  const result = await requireUser(method)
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

/** 後台工作人員（admin／user）的基本資料加上其有效權限與課程存取限制。 */
export interface StaffUser {
  id: string
  email?: string | null
  name?: string | null
  role: UserRole
  permissions: PermissionMap
  /** null = 未受限制；陣列 = 僅能存取這些課程 */
  restrictedCourseIds: string[] | null
}

function forbidden(user: { id: string; email?: string | null }, permission?: PermissionKey) {
  return error("權限不足", 403, {
    code: "FORBIDDEN",
    userId: user.id,
    userEmail: user.email ?? undefined,
    detail: permission ? { permission } : undefined
  }) as NextResponse
}

/** 後台守衛的回傳型別：通過時帶 StaffUser，否則帶可直接回傳的錯誤回應。 */
export type StaffGuardResult = { user: StaffUser } | { response: NextResponse }

/**
 * 要求登入者為後台工作人員（admin 或 user）；student 角色一律拒絕。
 * 回傳的 user 帶有依「角色預設＋管理員覆寫」計算出的有效權限與課程存取限制，
 * 後續的權限鍵與課程存取檢查都以此為準，不信任任何前端傳入的權限資訊。
 */
export async function requireStaff(method?: string): Promise<StaffGuardResult> {
  const result = await requireUser(method)
  // requireUser 的推論回傳型別是帶 optional 鍵的聯集，`in` 無法判別，
  // 改以 response 是否有值收窄並重組回傳物件，確保型別乾淨。
  if (result.response) return { response: result.response }
  if (result.user.role !== "admin" && result.user.role !== "user")
    return { response: forbidden(result.user) }
  const context = await loadStaffPermissionContext(result.user.id, result.user.role)
  const user: StaffUser = {
    id: result.user.id,
    email: result.user.email,
    name: result.user.name,
    role: result.user.role,
    permissions: context.permissions,
    restrictedCourseIds: context.restrictedCourseIds
  }
  return { user }
}

/** 要求具備單一權限鍵（admin 由權限解析直接全開，不需另外判斷）。 */
export async function requirePermission(
  key: PermissionKey,
  method?: string
): Promise<StaffGuardResult> {
  const result = await requireStaff(method)
  if ("response" in result) return result
  if (!result.user.permissions[key]) return { response: forbidden(result.user, key) }
  return result
}

/**
 * 課程存取檢查：可存取時回傳 null，否則回傳與「課程不存在」完全相同的 404 回應，
 * 讓受限使用者無法分辨課程是不存在還是自己無權存取（避免列舉受限課程）。
 */
export function courseAccessError(user: StaffUser, courseId: string) {
  if (canAccessCourse(user.restrictedCourseIds, courseId)) return null
  return error("課程不存在", 404, {
    code: "NOT_FOUND",
    userId: user.id,
    userEmail: user.email ?? undefined,
    courseId
  }) as NextResponse
}

/** 同上，但用於以 sessionId 定址的路由：回應與「Session 不存在」相同，避免洩漏。 */
export function sessionAccessError(user: StaffUser, courseId: string) {
  if (canAccessCourse(user.restrictedCourseIds, courseId)) return null
  return error("點名 Session 不存在", 404, {
    code: "NOT_FOUND",
    userId: user.id,
    userEmail: user.email ?? undefined,
    courseId
  }) as NextResponse
}

/**
 * 解析並驗證 JSON 請求內容。
 *
 * context 為選填的錯誤情境（路徑、登入帳號…）。學生也能呼叫的端點應傳入已知的
 * userId：格式錯誤的請求才會計入該帳號自己的錯誤紀錄額度，而不是落到所有流程
 * 共用的額度（見 error-events.ts）。
 */
export async function parseJson<T>(
  request: Request,
  schema: ZodSchema<T>,
  context?: ErrorEventContext
) {
  try {
    const body = await readBoundedJsonBody(request)
    return { data: schema.parse(body) }
  } catch (cause) {
    if (cause instanceof RequestSecurityError) {
      return { response: error(cause.message, cause.status, context) }
    }
    if (cause instanceof ZodError) {
      return {
        response: error(cause.issues[0]?.message ?? "資料格式錯誤", 400, {
          ...context,
          code: "VALIDATION_ERROR"
        })
      }
    }
    return { response: error("資料格式錯誤", 400, { ...context, code: "VALIDATION_ERROR" }) }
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
