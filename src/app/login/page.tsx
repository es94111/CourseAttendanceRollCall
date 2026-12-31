import { cookies, headers } from "next/headers"
import { redirect } from "next/navigation"
import { EntryHelp, EntryQuestions } from "@/components/auth/EntryHelp"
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
    <main className="entry-page">
      <header className="entry-top">
        <span>
          <svg width="33" height="33" viewBox="0 0 38 38" aria-hidden="true">
            <rect width="38" height="38" rx="11" fill="#3155d6" />
            <path
              d="M9 15V9h6m8 0h6v6M9 23v6h6m8 0h6v-6m-15-4 3.5 3.5L24 15"
              stroke="white"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="none"
            />
          </svg>
          {t("課堂點名", "Roll call")}
        </span>
        <PreferenceControls />
      </header>
      <div className="entry-wrap">
        <div className="entry-sheet">
          <div className="entry-art" aria-hidden="true" />
          <section className="entry-content">
            <div className="mb-6">
              <h1 className="mb-2">{t("課堂點名系統", "Course attendance")}</h1>
              <p className="text-muted" style={{ margin: 0 }}>
                {t("輕鬆簽到，掌握出席紀錄", "Check in and review your attendance")}
              </p>
              <p className="text-muted" style={{ margin: "4px 0", fontSize: "0.875rem" }}>
                {allowedDomains.length > 0
                  ? t(
                      `請使用 ${domainList(allowedDomains)} 的 Google 帳號登入`,
                      `Sign in with your ${domainList(allowedDomains)} Google account`
                    )
                  : null}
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

            <EntryHelp />
          </section>
        </div>
        <div className="entry-notes">
          <div>
            <strong>{t("課堂簽到", "Class check-in")}</strong>
            {t("掃描教室投影幕上的 QR Code", "Scan the code on the classroom screen")}
          </div>
          <div>
            <strong>{t("出席紀錄", "Attendance")}</strong>
            {t("登入後查看個人簽到紀錄", "Sign in to view your history")}
          </div>
          <div>
            <strong>{t("課程管理", "Manage classes")}</strong>
            {t("授課者與代開者登入後開啟點名", "Sign in to start an authorized roll call")}
          </div>
        </div>
        <EntryQuestions />
      </div>
    </main>
  )
}
