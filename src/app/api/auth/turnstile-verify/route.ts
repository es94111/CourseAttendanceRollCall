import { NextResponse } from "next/server"
import { error, json } from "@/lib/api"
import { prisma } from "@/lib/prisma"
import { checkRateLimit } from "@/lib/rate-limit"
import { getClientIpMetadata, sourceNetworkKey } from "@/lib/request-ip"
import {
  hasTrustedRequestOrigin,
  RequestSecurityError,
  readBoundedJsonBody
} from "@/lib/request-security"
import {
  getTurnstileSiteKeySafe,
  isTurnstileEnabledSafe,
  verifyTurnstileToken
} from "@/lib/turnstile"
import {
  claimTurnstileWidgetToken,
  issueTurnstileVerification,
  TURNSTILE_VERIFICATION_COOKIE,
  TURNSTILE_VERIFICATION_TTL_MS,
  type TurnstileVerificationClient
} from "@/lib/turnstile-verification"

// Turnstile 驗證簽發端點（A-B1）：/checkin 的 widget 拿到 token 後，先送
// 到這裡由伺服器端向 Cloudflare 驗證；通過才簽發一筆短效、單次使用的
// 驗證紀錄（見 src/lib/turnstile-verification.ts），並以 HttpOnly 簽名
// cookie 交給瀏覽器。Auth.js signIn callback 在 Google 回呼時檢查並
// 作廢該筆紀錄，沒有紀錄的登入一律拒絕——直接 signIn("google") 繞不過。
//
// GET 只回傳公開的 siteKey 與是否啟用，供 /checkin 決定要不要渲染 widget。

export async function GET() {
  // 半設定時 isTurnstileEnabled() 會拋錯（A Low-3／C L2）：安全版回
  // false，不讓例外冒泡成 500。
  const enabled = isTurnstileEnabledSafe()
  return json({
    enabled,
    siteKey: enabled ? getTurnstileSiteKeySafe() : null
  })
}

export async function POST(request: Request) {
  if (!hasTrustedRequestOrigin(request.headers, { requireProvenance: true, method: "POST" })) {
    return error("請求來源驗證失敗", 403, { code: "ORIGIN_UNTRUSTED" })
  }
  const { ipAddress } = getClientIpMetadata(request.headers)
  // 每來源網路速率限制（C L1）：widget token 驗證是未登入即可呼叫的端點，
  // 單一來源高頻重放不得無限嘗試；並行重放本身由認領去重擋下（A Low-1）。
  // key 用 sourceNetworkKey（IPv6 以 /64 計），與 checkin-sessions 一致：
  // 只用單一 IP 時，同一 /64 的攻擊者輪替位址就能繞過上限。
  const rate = checkRateLimit(`turnstile-verify:${sourceNetworkKey(ipAddress)}`, {
    limit: 10,
    windowMs: 60 * 1000
  })
  if (!rate.allowed) {
    const response = error("請求過於頻繁，請稍候再試", 429, {
      code: "RATE_LIMITED",
      ipAddress
    })
    response.headers.set("Retry-After", String(rate.retryAfterSeconds))
    return response
  }
  if (!isTurnstileEnabledSafe()) {
    return error("登入驗證尚未設定，請聯絡課程管理員", 503, { code: "TURNSTILE_FAILED" })
  }
  // 有界 JSON 內容（C L1）：64KB 上限，超大／錯誤格式的內容回 400／413／415，
  // 不用無上限的 request.json()。
  let body: unknown
  try {
    body = await readBoundedJsonBody(request)
  } catch (cause) {
    if (cause instanceof RequestSecurityError) {
      return error(cause.message, cause.status, { ipAddress })
    }
    return error("資料格式錯誤", 400, { code: "VALIDATION_ERROR", ipAddress })
  }
  const token =
    body !== null && typeof body === "object" && "token" in body
      ? ((body as { token?: unknown }).token ?? null)
      : null
  const widgetToken = typeof token === "string" ? token : null
  if (widgetToken) {
    // 同一 widget token 只可認領一次（A Low-1）：並行重放的第二筆在
    // 認領時即被擋下，不打 Cloudflare、不簽發驗證紀錄。
    let claimed: boolean
    try {
      claimed = await claimTurnstileWidgetToken(
        widgetToken,
        prisma as unknown as TurnstileVerificationClient
      )
    } catch {
      return error("登入驗證尚未設定，請聯絡課程管理員", 503, { code: "TURNSTILE_FAILED" })
    }
    if (!claimed) {
      return error("機器人驗證已使用過，請重新完成驗證", 400, {
        code: "TURNSTILE_FAILED",
        ipAddress
      })
    }
  }
  const result = await verifyTurnstileToken(widgetToken, ipAddress)
  if (!result.success) {
    return error("機器人驗證未通過", 400, {
      code: "TURNSTILE_FAILED",
      ipAddress,
      detail: { errorCodes: result.errorCodes }
    })
  }
  let issued: { cookieValue: string; expiresAtMs: number }
  try {
    issued = await issueTurnstileVerification(prisma as unknown as TurnstileVerificationClient)
  } catch {
    return error("登入驗證尚未設定，請聯絡課程管理員", 503, { code: "TURNSTILE_FAILED" })
  }
  const response = NextResponse.json(
    { verified: true, expiresAt: new Date(issued.expiresAtMs).toISOString() },
    { headers: { "Cache-Control": "no-store" } }
  )
  response.cookies.set(TURNSTILE_VERIFICATION_COOKIE, issued.cookieValue, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/api/auth",
    maxAge: Math.floor(TURNSTILE_VERIFICATION_TTL_MS / 1000)
  })
  return response
}
