import NextAuth from "next-auth"
import Google from "next-auth/providers/google"
import { writeAuditLogBestEffort } from "@/lib/audit"
import { createAuthAdapter } from "@/lib/auth-adapter"
import { extractEmailDomain } from "@/lib/auth-domain"
import { hasVerifiedGoogleEmail } from "@/lib/auth-email-verified"
import { resolveSignInRole } from "@/lib/auth-role"
import { SESSION_TOKEN_COOKIE_NAME } from "@/lib/auth-session"
import { normalizeEmail } from "@/lib/email"
import { recordErrorEvent } from "@/lib/error-events"
import { prisma } from "@/lib/prisma"
import { isTurnstileEnabledSafe, isTurnstileRequired } from "@/lib/turnstile"
import {
  consumeTurnstileVerification,
  revokeTurnstileVerification,
  TURNSTILE_VERIFICATION_COOKIE,
  type TurnstileVerificationClient
} from "@/lib/turnstile-verification"

// Auth.js signIn callback 階段沒有 Turnstile token 可驗，唯一能讀到的
// 是瀏覽器帶來的 cookie：讀取簽名驗證 cookie 並以 DB 紀錄原子作廢。
// next/headers 在 callback 執行期（route handler 內）可用；測試或
// 非請求情境讀不到時視為無驗證紀錄，fail-closed。
async function readTurnstileVerificationCookie(): Promise<string | null> {
  try {
    const { cookies } = await import("next/headers")
    const store = await cookies()
    return store.get(TURNSTILE_VERIFICATION_COOKIE)?.value ?? null
  } catch {
    return null
  }
}

// NEXTAUTH_SECRET／QR_SECRET 的啟動檢查不在此處：見 src/instrumentation.ts
// 的 register()，在伺服器啟動時明確呼叫 assertStartupSecrets()。不要在
// import 時順帶驗證——import 時序不保證在健康檢查之前，且過去用
// NEXT_PHASE 判斷建置期的方式可被環境變數覆寫，等於留一個可關掉的開關。

// trustHost 只在已設定對外網址（NEXTAUTH_URL / AUTH_URL）或非正式環境時啟用：
// 正式環境未設網址時拒絕以 Host 標頭推導來源（見 L1），Auth.js 會因
// UntrustedHost 拒絕登入而非靜默信任攻擊者提供的 Host。
const configuredAuthUrl = process.env.NEXTAUTH_URL?.trim() || process.env.AUTH_URL?.trim()
const trustHost = Boolean(configuredAuthUrl) || process.env.NODE_ENV !== "production"

async function loadAllowedEmailDomains(): Promise<string[]> {
  const rows = await prisma.allowedEmailDomain.findMany({ select: { domain: true } })
  return rows.map((row) => row.domain.toLowerCase())
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  adapter: createAuthAdapter(prisma),
  trustHost,
  // Database session 明確有效期：最長 7 天、每 1 天刷新一次過期時間。
  // 之前未設 maxAge/updateAge，session 依 Auth.js 預設行為可能長期有效，
  // 且管理員無撤銷手段；撤銷見 DELETE /api/users/[id]/sessions。
  session: { strategy: "database", maxAge: 7 * 24 * 60 * 60, updateAge: 24 * 60 * 60 },
  cookies: {
    sessionToken: {
      name: SESSION_TOKEN_COOKIE_NAME,
      options: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: process.env.NODE_ENV === "production"
      }
    }
  },
  providers: [
    Google({
      clientId: process.env.GOOGLE_CLIENT_ID ?? "",
      clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? "",
      allowDangerousEmailAccountLinking: true,
      authorization: {
        params: {
          prompt: "select_account",
          max_age: "0"
        }
      }
    })
  ],
  callbacks: {
    async signIn({ user, account, profile }) {
      const userEmail = normalizeEmail(user.email)
      const profileEmail = normalizeEmail(typeof profile?.email === "string" ? profile.email : null)
      if (!userEmail) return false
      // Turnstile 未設定時的 fail-closed 檢查必須在 Auth.js 層做（A-2）：
      // 只擋 /login 表單不夠，學生主流程 /checkin 直接 signIn("google")、
      // 以及直接打 /api/auth/signin/google 都會繞過表單檢查。正式環境
      // 未設 Turnstile 時，任何登入都在這裡拒絕，導回登入頁說明原因。
      // Token 本身的驗證在 /login 的 loginAction（表單）與
      // /api/auth/turnstile-verify（/checkin widget）做，驗證通過後
      // 簽發一筆短效、單次使用的伺服器端紀錄（見 turnstile-verification）。
      // 這裡檢查該筆紀錄：Turnstile 已設定時，沒有有效紀錄的登入
      // （直接打 /api/auth/signin/google、/checkin 未經 widget 直接
      // signIn）一律拒絕；紀錄驗證後立即作廢，不可重用。
      // 半設定時 isTurnstileEnabled() 會拋錯（A Low-3）：安全版回 false，
      // 後面的 isTurnstileRequired() 會把半設定視為必須設定而拒絕登入，
      // 導回 turnstile-not-configured，不讓例外冒泡成 500。
      if (isTurnstileEnabledSafe()) {
        const verified = await consumeTurnstileVerification(
          await readTurnstileVerificationCookie(),
          prisma as unknown as TurnstileVerificationClient
        ).catch(() => false)
        if (!verified) {
          await recordErrorEvent({
            code: "TURNSTILE_FAILED",
            httpStatus: 400,
            message: "機器人驗證未通過，請重新完成驗證後再登入",
            path: "/login",
            method: "POST",
            userEmail
          })
          return "/login?error=turnstile-failed"
        }
      }
      if (isTurnstileRequired()) {
        await recordErrorEvent({
          code: "TURNSTILE_FAILED",
          httpStatus: 503,
          message: "登入驗證尚未設定，請聯絡課程管理員",
          path: "/login",
          method: "POST",
          userEmail
        })
        return "/login?error=turnstile-not-configured"
      }
      // 帳號是以 Email 對應既有使用者（allowDangerousEmailAccountLinking），因此 Email 必須
      // 是 Google 已驗證過的；未驗證的 Email 不可拿來繼承既有帳號的角色與學生綁定。
      if (account?.provider === "google" && !hasVerifiedGoogleEmail(profile)) {
        await recordErrorEvent({
          code: "FORBIDDEN",
          httpStatus: 403,
          message: "Google 帳號的 Email 尚未通過驗證，無法登入",
          path: "/login",
          method: "POST",
          userEmail
        })
        // 回傳登入頁網址而非 false：false 會被導向 Auth.js 內建的英文錯誤頁，
        // 使用者看不到原因與錯誤代碼。
        return "/login?error=email-unverified"
      }
      if (account?.provider === "google" && profileEmail && profileEmail !== userEmail) {
        await prisma.account.deleteMany({
          where: {
            provider: account.provider,
            providerAccountId: account.providerAccountId
          }
        })
        await recordErrorEvent({
          code: "ACCOUNT_MISMATCH",
          httpStatus: 400,
          message: "Google 帳號連結異常，系統已清除錯誤連結",
          path: "/login",
          method: "POST",
          userEmail,
          detail: { profileEmail }
        })
        return "/login?error=account-mismatch"
      }
      const allowedDomains = await loadAllowedEmailDomains()
      if (allowedDomains.length > 0) {
        const domain = extractEmailDomain(userEmail)
        if (!domain || !allowedDomains.includes(domain)) {
          if (account?.provider) {
            await prisma.account.deleteMany({
              where: {
                provider: account.provider,
                providerAccountId: account.providerAccountId
              }
            })
          }
          await recordErrorEvent({
            code: "DOMAIN_NOT_ALLOWED",
            httpStatus: 403,
            message: "此 Google 網域不被允許登入",
            path: "/login",
            method: "POST",
            userEmail,
            detail: { domain, allowedDomains }
          })
          return "/login?error=domain-not-allowed"
        }
      }
      const existing = await prisma.user.findUnique({ where: { email: userEmail } })
      const role = resolveSignInRole(userEmail, existing?.role ?? null, process.env.ADMIN_EMAILS)
      if (existing && existing.role !== role) {
        await prisma.user.update({ where: { id: existing.id }, data: { role } })
        // 登入流程自動調整角色不經過管理員的角色變更 API，仍須留下稽核；
        // 此處不在 NextAuth 交易內，採 best-effort（失敗會留下 audit_write_lost 告警）。
        await writeAuditLogBestEffort({
          eventType: "role_change",
          actorId: existing.id,
          actorEmail: "system:auth",
          target: { userId: existing.id, userEmail },
          oldValue: { role: existing.role },
          newValue: { role }
        })
      }
      return true
    },
    // 回傳值就是 /api/auth/session 的內容，頁面上的 JavaScript 讀得到，因此逐欄
    // 列出。傳入的 session 含有 sessionToken，直接回傳會讓 HttpOnly cookie 失去作用。
    async session({ session, user }) {
      return {
        expires: session.expires,
        user: {
          id: user.id,
          role: user.role,
          name: user.name,
          email: user.email,
          image: user.image
        }
      }
    }
  },
  events: {
    async createUser({ user }) {
      if (!user.id || !user.email) return
      const role = resolveSignInRole(user.email, null, process.env.ADMIN_EMAILS)
      if (role !== user.role) {
        await prisma.user.update({ where: { id: user.id }, data: { role } })
        await writeAuditLogBestEffort({
          eventType: "role_change",
          actorId: user.id,
          actorEmail: "system:auth",
          target: { userId: user.id, userEmail: user.email },
          oldValue: { role: user.role ?? null },
          newValue: { role }
        })
      }
    },
    async signIn({ user, account }) {
      await writeAuditLogBestEffort({
        eventType: "auth_login",
        actorId: user.id ?? null,
        actorEmail: user.email ?? "",
        target: { userId: user.id ?? null, provider: account?.provider ?? null }
      })
    },
    async signOut(message) {
      // 原生登出路徑（C Low-1）：之前只有 POST /api/auth/secure-signout
      // 會作廢未用的 Turnstile 單次驗證紀錄；直接走 Auth.js /api/auth/signout
      // 登出時紀錄與 cookie 會留下來，同一瀏覽器的下一位使用者在 5 分鐘內
      // 仍可用它登入。signOut 事件在兩條登出路徑都會觸發，在此順手作廢
      //（best-effort，失敗不影響登出本身）；secure-signout 呼叫 signOut
      // 時會再作廢一次，第二次回傳 false，無副作用。
      await revokeTurnstileVerification(
        await readTurnstileVerificationCookie(),
        prisma as unknown as TurnstileVerificationClient
      ).catch(() => undefined)
      const session = "session" in message ? message.session : null
      const userId =
        session && typeof session === "object" && "userId" in session
          ? String(session.userId ?? "") || null
          : null
      let actorEmail = ""
      if (userId) {
        const user = await prisma.user.findUnique({
          where: { id: userId },
          select: { email: true }
        })
        actorEmail = user?.email ?? ""
      }
      await writeAuditLogBestEffort({
        eventType: "auth_logout",
        actorId: userId,
        actorEmail,
        target: { userId }
      })
    }
  },
  pages: {
    signIn: "/login"
  }
})
