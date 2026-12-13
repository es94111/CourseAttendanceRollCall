import { logger } from "@/lib/logger"

const SITE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"

export interface TurnstileVerifyResult {
  success: boolean
  errorCodes?: string[]
}

function getTurnstileConfig() {
  const siteKey = process.env.TURNSTILE_SITE_KEY?.trim() || null
  const secretKey = process.env.TURNSTILE_SECRET_KEY?.trim() || null
  if (Boolean(siteKey) !== Boolean(secretKey)) {
    throw new Error("TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY must be configured together")
  }
  return { siteKey, secretKey }
}

/**
 * 正式環境是否必須設定 Turnstile：未設定時登入流程必須拒絕（見 login page
 * 與 auth.ts 的 signIn callback），不能靜默跳過機器人驗證。
 * 金鑰只配一半時 getTurnstileConfig() 會拋錯——那同樣是「未正確設定」，
 * fail-closed 回傳 true，不要讓例外變成繞過檢查的缺口。
 */
export function isTurnstileRequired(): boolean {
  if (process.env.NODE_ENV !== "production") return false
  try {
    return !isTurnstileEnabled()
  } catch {
    return true
  }
}

export function isTurnstileEnabled(): boolean {
  const { siteKey, secretKey } = getTurnstileConfig()
  return Boolean(siteKey && secretKey)
}

/**
 * 不拋錯版的 isTurnstileEnabled（A Low-3／C L2）：金鑰只配一半時
 * getTurnstileConfig() 會拋錯，「未正確設定」應視為未啟用、由呼叫端
 * 回 turnstile-not-configured／503，而不是讓例外冒泡成 500。
 * isTurnstileRequired() 本來就自行捕捉，維持原樣。
 */
export function isTurnstileEnabledSafe(): boolean {
  try {
    return isTurnstileEnabled()
  } catch {
    return false
  }
}

export function getTurnstileSiteKey(): string | null {
  return getTurnstileConfig().siteKey
}

/** 不拋錯版的 getTurnstileSiteKey（A Low-3／C L2）：半設定時回 null。 */
export function getTurnstileSiteKeySafe(): string | null {
  try {
    return getTurnstileSiteKey()
  } catch {
    return null
  }
}

export async function verifyTurnstileToken(
  token: string | null | undefined,
  remoteIp?: string | null
): Promise<TurnstileVerifyResult> {
  // 半設定時 getTurnstileConfig() 會拋錯（A Low-3）：在這裡捕捉並回
  // turnstile-not-configured，不要讓例外冒泡到呼叫端變成 500。
  let secret: string | null
  try {
    secret = getTurnstileConfig().secretKey
  } catch {
    return { success: false, errorCodes: ["turnstile-not-configured"] }
  }
  if (!secret) {
    // 正式環境未設定金鑰時拒絕驗證（fail-closed），不要靜默 success:true：
    // 否則機器人驗證形同不存在。開發／測試環境才允許跳過。
    if (process.env.NODE_ENV === "production") {
      logger.error("turnstile.not_configured_in_production", {})
      return { success: false, errorCodes: ["turnstile-not-configured"] }
    }
    return { success: true }
  }
  if (!token) {
    return { success: false, errorCodes: ["missing-input-response"] }
  }

  const body = new URLSearchParams()
  body.append("secret", secret)
  body.append("response", token)
  if (remoteIp) body.append("remoteip", remoteIp)

  try {
    const response = await fetch(SITE_VERIFY_URL, {
      method: "POST",
      body,
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      // 驗證請求帶密鑰，不得跟隨重新導向（B Low-3）。
      redirect: "error",
      cache: "no-store"
    })
    if (!response.ok) {
      logger.warn("turnstile.siteverify_http_error", { status: response.status })
      return { success: false, errorCodes: [`http-${response.status}`] }
    }
    const json = (await response.json()) as { success: boolean; "error-codes"?: string[] }
    if (!json.success) {
      logger.info("turnstile.verification_failed", { errorCodes: json["error-codes"] })
    }
    return { success: json.success, errorCodes: json["error-codes"] }
  } catch (error) {
    logger.error("turnstile.siteverify_exception", {
      error: error instanceof Error ? error.message : String(error)
    })
    return { success: false, errorCodes: ["network-error"] }
  }
}
