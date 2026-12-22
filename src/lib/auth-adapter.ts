import { PrismaAdapter } from "@auth/prisma-adapter"
import type { Adapter } from "next-auth/adapters"
import { hashSessionToken } from "@/lib/auth-session"
import type { prisma } from "@/lib/prisma"

/**
 * 包裝 PrismaAdapter，讓資料庫不保存可直接使用的登入 token（M8）：
 * - Session：只存 SHA-256。原文只在使用者的 HttpOnly cookie；回傳給 Auth.js
 *   的仍是原文，因為 Auth.js 會拿 createSession 的回傳值設定 cookie。
 * - Account：不存 Google 的 access／refresh／id token。本系統登入後不再呼叫
 *   Google API，沒有程式讀取它們。
 */
export function createAuthAdapter(client: typeof prisma): Adapter {
  const base = PrismaAdapter(client) as Required<Adapter>
  return {
    ...base,
    // 逐欄列出要保存的欄位，Auth.js 或 Google 日後多回傳的欄位也不會進資料庫。
    linkAccount: ({ userId, type, provider, providerAccountId }) =>
      base.linkAccount({ userId, type, provider, providerAccountId }),
    async createSession(session) {
      const created = await base.createSession({
        ...session,
        sessionToken: hashSessionToken(session.sessionToken)
      })
      return { ...created, sessionToken: session.sessionToken }
    },
    async getSessionAndUser(sessionToken) {
      const found = await base.getSessionAndUser(hashSessionToken(sessionToken))
      return found && { ...found, session: { ...found.session, sessionToken } }
    },
    async updateSession(session) {
      const updated = await base.updateSession({
        ...session,
        sessionToken: hashSessionToken(session.sessionToken)
      })
      return updated && { ...updated, sessionToken: session.sessionToken }
    },
    deleteSession: (sessionToken) => base.deleteSession(hashSessionToken(sessionToken))
  }
}
