import type { NextRequest } from "next/server"
import { error } from "@/lib/api"
import { handlers } from "@/lib/auth"
import { checkConnectionAccess } from "@/lib/connection-access"
import { isTurnstileRequired } from "@/lib/turnstile"

/**
 * 登入發起／回呼路徑（/api/auth/signin/*、/api/auth/callback/*）在交給
 * Auth.js 之前，先確認正式環境已設定 Turnstile（A-2 第二層防線）：
 * signIn callback 的檢查在 Google 回呼後才生效，直接打 signin 端點的
 * 繞路在這裡就被擋下。登出（/signout）與 session 查詢不在此限，
 * 不可把已登入的使用者鎖在登出流程之外。
 */
function turnstileNotConfigured(request: NextRequest): boolean {
  const path = new URL(request.url).pathname
  if (!/\/api\/auth\/(signin|callback)(\/|$)/.test(path)) return false
  try {
    return isTurnstileRequired()
  } catch {
    return process.env.NODE_ENV === "production"
  }
}

async function enforceAuthAccess(request: NextRequest) {
  const path = new URL(request.url).pathname
  const access = await checkConnectionAccess(request.headers, path)
  if (!access.allowed)
    // 改用 error() 讓此次封鎖也記錄到「錯誤紀錄」；access.reason 可能包含環境變數
    // 名稱或命中的封鎖規則內容，僅記錄於 detail 供管理後台查看，不回給使用者。
    return error("此連線來源已被封鎖，請聯絡課程管理員", 403, {
      code: "CONNECTION_BLOCKED",
      path,
      method: request.method,
      ipAddress: access.identity.ipAddress,
      ipCountry: access.identity.ipCountry,
      userAgent: access.identity.userAgent,
      detail: { internalReason: access.reason }
    })
  return null
}

export async function GET(request: NextRequest) {
  // GET 回呼（Google 導回 /api/auth/callback/google）也要擋（A L1）：
  // 只有 POST 檢查時，直接以 GET 打回呼路徑可繞過「未設定就不得登入」。
  // turnstileNotConfigured 只命中 signin／callback 路徑，session 查詢
  // 與登出不受影響。
  if (turnstileNotConfigured(request)) {
    return error("登入驗證尚未設定，請聯絡課程管理員", 503, {
      code: "TURNSTILE_FAILED",
      path: new URL(request.url).pathname,
      method: "GET"
    })
  }
  const blocked = await enforceAuthAccess(request)
  if (blocked) return blocked
  return handlers.GET(request)
}

export async function POST(request: NextRequest) {
  if (turnstileNotConfigured(request)) {
    return error("登入驗證尚未設定，請聯絡課程管理員", 503, {
      code: "TURNSTILE_FAILED",
      path: new URL(request.url).pathname,
      method: "POST"
    })
  }
  const blocked = await enforceAuthAccess(request)
  if (blocked) return blocked
  return handlers.POST(request)
}
