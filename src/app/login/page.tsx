import { cookies, headers } from "next/headers"
import { redirect } from "next/navigation"
import { LoginForm } from "@/components/auth/LoginForm"
import { ErrorCodeBadge } from "@/components/shared/ErrorCodeBadge"
import { PreferenceControls } from "@/components/shared/PreferenceControls"
import { signIn } from "@/lib/auth"
import { recordErrorEvent } from "@/lib/error-events"
import { getPreferences } from "@/lib/i18n-server"
import { prisma } from "@/lib/prisma"
import { getClientIpMetadata } from "@/lib/request-ip"
import {
  getTurnstileSiteKeySafe,
  isTurnstileEnabledSafe,
  isTurnstileRequired,
  verifyTurnstileToken
} from "@/lib/turnstile"
import {
  claimTurnstileWidgetToken,
  issueTurnstileVerification,
  TURNSTILE_VERIFICATION_COOKIE,
  TURNSTILE_VERIFICATION_TTL_MS,
  type TurnstileVerificationClient
} from "@/lib/turnstile-verification"
import type { ErrorEventCode } from "@/types"

// 將 /login?error= 的查詢字串對應回穩定的錯誤代碼，供畫面顯示給學生／管理員。
// 「connection-blocked」已在 checkConnectionAccess 內部以 CONNECTION_BLOCKED 記錄，
// 這裡僅需對應顯示用的代碼，不重複寫入。
const LOGIN_ERROR_CODES: Record<string, ErrorEventCode> = {
  "account-mismatch": "ACCOUNT_MISMATCH",
  "connection-blocked": "CONNECTION_BLOCKED",
  "turnstile-failed": "TURNSTILE_FAILED",
  "turnstile-not-configured": "TURNSTILE_FAILED",
  "domain-not-allowed": "DOMAIN_NOT_ALLOWED",
  "email-unverified": "FORBIDDEN"
}

export default async function LoginPage({
  searchParams
}: {
  searchParams?: Promise<{ error?: string }>
}) {
  const params = await searchParams
  const { t } = await getPreferences()
  const domainList = (allowedDomains: string[]) =>
    allowedDomains.map((domain) => `@${domain}`).join(t("、", ", "))
  const error = params?.error
  const errorCode = error ? LOGIN_ERROR_CODES[error] : undefined
  // 半設定時 isTurnstileEnabled()／getTurnstileSiteKey() 會拋錯（A Low-3）：
  // 安全版回 false／null，由登入流程回 turnstile-not-configured，
  // 不讓登入頁本身 500。
  const turnstileEnabled = isTurnstileEnabledSafe()
  const turnstileSiteKey = getTurnstileSiteKeySafe()
  const allowedDomains = (
    await prisma.allowedEmailDomain.findMany({ orderBy: { domain: "asc" } })
  ).map((row) => row.domain)

  async function loginAction(formData: FormData) {
    "use server"
    // 正式環境未設定 Turnstile 時拒絕登入（L10），不要靜默跳過機器人驗證。
    if (isTurnstileRequired()) {
      const { ipAddress, ipCountry } = getClientIpMetadata(await headers())
      await recordErrorEvent({
        code: "TURNSTILE_FAILED",
        httpStatus: 503,
        message: "登入驗證尚未設定，請聯絡課程管理員",
        path: "/login",
        method: "POST",
        ipAddress,
        ipCountry
      })
      redirect("/login?error=turnstile-not-configured")
    }
    if (isTurnstileEnabledSafe()) {
      const tokenValue = formData.get("cf-turnstile-response")
      const token = typeof tokenValue === "string" ? tokenValue : null
      const { ipAddress, ipCountry } = getClientIpMetadata(await headers())
      // 同一 widget token 只可認領一次（A Low-1）：與 /api/auth/turnstile-verify
      // 同法處理，登入表單路徑的並行重放同樣只能鑄出一筆驗證紀錄。
      // 認領失敗（重放）或認領出錯（DB 不可用）都不得放行登入。
      let claimed = true
      if (token) {
        try {
          claimed = await claimTurnstileWidgetToken(
            token,
            prisma as unknown as TurnstileVerificationClient
          )
        } catch {
          claimed = false
        }
      }
      const result = claimed ? await verifyTurnstileToken(token, ipAddress) : { success: false }
      if (!result.success) {
        await recordErrorEvent({
          code: "TURNSTILE_FAILED",
          httpStatus: 400,
          message: "機器人驗證未通過",
          path: "/login",
          method: "POST",
          ipAddress,
          ipCountry
        })
        redirect("/login?error=turnstile-failed")
      }
      // 驗證通過後簽發單次驗證紀錄（A-B1）：Auth.js signIn callback
      // 在 Google 回呼時檢查並作廢它，沒有紀錄的登入會被擋下。
      // 簽發失敗（例如 DB 不可用）時不得放行登入。
      try {
        const issued = await issueTurnstileVerification(
          prisma as unknown as TurnstileVerificationClient
        )
        const store = await cookies()
        store.set(TURNSTILE_VERIFICATION_COOKIE, issued.cookieValue, {
          httpOnly: true,
          sameSite: "lax",
          secure: process.env.NODE_ENV === "production",
          path: "/api/auth",
          maxAge: Math.floor(TURNSTILE_VERIFICATION_TTL_MS / 1000)
        })
      } catch {
        await recordErrorEvent({
          code: "TURNSTILE_FAILED",
          httpStatus: 503,
          message: "登入驗證尚未設定，請聯絡課程管理員",
          path: "/login",
          method: "POST",
          ipAddress,
          ipCountry
        })
        redirect("/login?error=turnstile-failed")
      }
    }
    const domains = await prisma.allowedEmailDomain.findMany({ select: { domain: true } })
    const authorizationParams = domains.length === 1 ? { hd: domains[0].domain } : undefined
    await signIn("google", { redirectTo: "/post-login" }, authorizationParams)
  }

  return (
    <main className="min-h-dvh grid place-items-center px-4 py-10 bg-linear-to-b from-primary-50 via-paper to-paper">
      <div className="w-full max-w-md">
        <div className="flex justify-end mb-4">
          <PreferenceControls />
        </div>
        <div className="flex items-center justify-center gap-2 mb-6">
          <span className="inline-grid place-items-center w-10 h-10 rounded-xl bg-linear-to-br from-primary-600 to-primary-300 text-white shadow-card">
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <path d="M9 11l3 3L22 4" />
              <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
            </svg>
          </span>
          <span className="font-bold text-lg text-primary-900 tracking-tight">
            {t("課程點名系統", "Course Attendance Roll Call")}
          </span>
        </div>

        <section className="panel" style={{ marginTop: 0, padding: "28px 24px" }}>
          <div className="text-center mb-6">
            <h1 className="mb-2">{t("歡迎回來", "Welcome back")}</h1>
            <p className="text-muted" style={{ margin: 0 }}>
              {allowedDomains.length > 0
                ? t(
                    `請使用 ${domainList(allowedDomains)} 的 Google 帳號登入`,
                    `Sign in with your ${domainList(allowedDomains)} Google account`
                  )
                : t("請使用 Google 帳號登入以繼續", "Sign in with your Google account to continue")}
            </p>
          </div>
          {error === "account-mismatch" && (
            <div className="status-card error">
              <strong>{t("Google 帳號連結異常", "Google account link problem")}</strong>
              <p style={{ margin: 0 }}>
                {t(
                  "系統已清除錯誤連結，請重新選擇正確的 Google 帳號登入。",
                  "The incorrect link has been cleared. Please sign in again with the correct Google account."
                )}
              </p>
              {errorCode && <ErrorCodeBadge code={errorCode} />}
            </div>
          )}
          {error === "connection-blocked" && (
            <div className="status-card error">
              <strong>{t("此連線來源已被封鎖", "This connection source is blocked")}</strong>
              <p style={{ margin: 0 }}>
                {t(
                  "你的網路位置不在系統允許的範圍內，若有疑問請聯絡課程管理員。",
                  "Your network location is outside the allowed range. Contact the course administrator if you have questions."
                )}
              </p>
              {errorCode && <ErrorCodeBadge code={errorCode} />}
            </div>
          )}
          {error === "turnstile-failed" && (
            <div className="status-card error">
              <strong>{t("機器人驗證未通過", "Bot verification failed")}</strong>
              <p style={{ margin: 0 }}>
                {t(
                  "請重新完成 Cloudflare 驗證後再試一次。",
                  "Please complete the Cloudflare verification again and retry."
                )}
              </p>
              {errorCode && <ErrorCodeBadge code={errorCode} />}
            </div>
          )}
          {error === "domain-not-allowed" && (
            <div className="status-card error">
              <strong>{t("不允許的 Google 網域", "Google domain not allowed")}</strong>
              <p style={{ margin: 0 }}>
                {allowedDomains.length > 0
                  ? t(
                      `本系統僅允許 ${domainList(allowedDomains)} 的 Google 帳號登入，請改用授權網域登入。`,
                      `Only ${domainList(allowedDomains)} Google accounts can sign in. Please use an authorized domain.`
                    )
                  : t(
                      "本系統限制 Google 網域，請聯絡管理員確認你的帳號可登入。",
                      "Google domains are restricted. Please ask the administrator to confirm your account can sign in."
                    )}
              </p>
              {errorCode && <ErrorCodeBadge code={errorCode} />}
            </div>
          )}
          {error === "email-unverified" && (
            <div className="status-card error">
              <strong>
                {t("Google 帳號的 Email 尚未驗證", "Google account email not verified")}
              </strong>
              <p style={{ margin: 0 }}>
                {t(
                  "請先在 Google 帳號完成 Email 驗證，或改用已驗證的 Google 帳號登入。",
                  "Verify the email address on your Google account first, or sign in with a verified Google account."
                )}
              </p>
              {errorCode && <ErrorCodeBadge code={errorCode} />}
            </div>
          )}

          <LoginForm
            action={loginAction}
            turnstileSiteKey={turnstileEnabled ? turnstileSiteKey : null}
          />

          <p
            className="text-muted"
            style={{ marginTop: 18, marginBottom: 0, fontSize: "0.8125rem", textAlign: "center" }}
          >
            {t(
              "登入即表示同意系統紀錄你的點名動作以供稽核。",
              "By signing in, you agree that your check-in activity is recorded for auditing."
            )}
          </p>
        </section>

        <p
          className="text-muted"
          style={{ marginTop: 16, fontSize: "0.8125rem", textAlign: "center" }}
        >
          {t(
            "僅限授權帳號使用 ‧ 如有問題請聯絡課程管理員",
            "Authorized accounts only ‧ Contact the course administrator if you need help"
          )}
        </p>
      </div>
    </main>
  )
}
