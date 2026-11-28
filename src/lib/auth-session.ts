import { getToken } from "next-auth/jwt"
import { prisma } from "@/lib/prisma"

export const SESSION_TOKEN_COOKIE_NAME = `${process.env.NODE_ENV === "production" ? "__Secure-" : ""}authjs.session-token`

export async function getAdminStreamSessionCheck(request: Request, userId: string) {
  // 只讀取建立串流時 Auth.js 使用的 cookie，不因串流活動延長登入期限。
  const sessionToken = await getToken({
    req: { headers: new Headers({ cookie: request.headers.get("cookie") ?? "" }) },
    cookieName: SESSION_TOKEN_COOKIE_NAME,
    raw: true
  })

  return async () => {
    if (!sessionToken) return false
    const session = await prisma.session.findUnique({
      where: { sessionToken, userId, user: { role: "admin" } },
      select: { expires: true }
    })
    return session !== null && session.expires.getTime() > Date.now()
  }
}
