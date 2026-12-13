import { NextResponse } from "next/server"
import { error, json } from "@/lib/api"
import { prisma } from "@/lib/prisma"
import { getClientIpMetadata } from "@/lib/request-ip"
import { hasTrustedRequestOrigin } from "@/lib/request-security"
import { getTurnstileSiteKey, isTurnstileEnabled, verifyTurnstileToken } from "@/lib/turnstile"
import {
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
  return json({
    enabled: isTurnstileEnabled(),
    siteKey: isTurnstileEnabled() ? getTurnstileSiteKey() : null
  })
}

export async function POST(request: Request) {
  if (!hasTrustedRequestOrigin(request.headers, { requireProvenance: true, method: "POST" })) {
    return error("請求來源驗證失敗", 403, { code: "ORIGIN_UNTRUSTED" })
  }
  if (!isTurnstileEnabled()) {
    return error("登入驗證尚未設定，請聯絡課程管理員", 503, { code: "TURNSTILE_FAILED" })
  }
  const body = (await request.json().catch(() => null)) as { token?: unknown } | null
  const token = typeof body?.token === "string" ? body.token : null
  const { ipAddress } = getClientIpMetadata(request.headers)
  const result = await verifyTurnstileToken(token, ipAddress)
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
