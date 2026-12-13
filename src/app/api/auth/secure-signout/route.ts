import { NextResponse } from "next/server"
import { error } from "@/lib/api"
import { signOut } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { hasTrustedRequestOrigin } from "@/lib/request-security"
import {
  revokeTurnstileVerification,
  TURNSTILE_VERIFICATION_COOKIE,
  type TurnstileVerificationClient
} from "@/lib/turnstile-verification"

// 登出時順手作廢未用的 Turnstile 單次驗證紀錄並清除 cookie（C3）：
// 驗證完還沒登入就登出／換人用同一台瀏覽器時，紀錄仍在效期內；
// 只清 session 不清這筆紀錄，同一瀏覽器的下一個使用者仍可用它登入。
// 作廢是 best-effort（cookie 缺失／簽名不對／紀錄已作廢都不影響登出）。
async function readTurnstileVerificationCookie(): Promise<string | null> {
  try {
    const { cookies } = await import("next/headers")
    const store = await cookies()
    return store.get(TURNSTILE_VERIFICATION_COOKIE)?.value ?? null
  } catch {
    return null
  }
}

export async function POST(request: Request) {
  if (!hasTrustedRequestOrigin(request.headers, { requireProvenance: true, method: "POST" }))
    return error("請求來源驗證失敗", 403)
  const cookieValue = await readTurnstileVerificationCookie()
  if (cookieValue) {
    await revokeTurnstileVerification(
      cookieValue,
      prisma as unknown as TurnstileVerificationClient
    ).catch(() => undefined)
  }
  await signOut({ redirect: false })
  const response = new NextResponse(null, { status: 204 })
  response.cookies.set(TURNSTILE_VERIFICATION_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/api/auth",
    maxAge: 0
  })
  return response
}
