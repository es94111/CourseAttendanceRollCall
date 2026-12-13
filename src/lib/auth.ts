import { PrismaAdapter } from "@auth/prisma-adapter"
import NextAuth from "next-auth"
import Google from "next-auth/providers/google"
import { writeAuditLogBestEffort } from "@/lib/audit"
import { extractEmailDomain } from "@/lib/auth-domain"
import { hasVerifiedGoogleEmail } from "@/lib/auth-email-verified"
import { resolveSignInRole } from "@/lib/auth-role"
import { SESSION_TOKEN_COOKIE_NAME } from "@/lib/auth-session"
import { normalizeEmail } from "@/lib/email"
import { recordErrorEvent } from "@/lib/error-events"
import { prisma } from "@/lib/prisma"
import { assertNextAuthSecret } from "@/lib/secrets"

// 啟動時驗證 NEXTAUTH_SECRET：缺失、過短或佔位值直接拒絕啟動（拋錯），
// 不讓服務帶著公開／可猜的簽章密鑰上線。`next build` 階段跳過驗證：
// Docker 映像建置時本來就沒有密鑰（密鑰只在執行期注入），建置期拋錯
// 會讓映像建不出來；`next start` 與第一次請求時仍會驗證。
if (process.env.NEXT_PHASE !== "phase-production-build") {
  assertNextAuthSecret()
}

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
  adapter: PrismaAdapter(prisma),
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
    async session({ session, user }) {
      if (session.user) {
        session.user.id = user.id
        session.user.role = user.role
      }
      return session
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
