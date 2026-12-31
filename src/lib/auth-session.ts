import { createHash } from "node:crypto"
import { getToken } from "next-auth/jwt"
import {
  canAccessCourse,
  type PermissionKey,
  resolveEffectivePermissions,
  sanitizePermissionOverrides
} from "@/lib/permissions"
import { prisma } from "@/lib/prisma"

export const SESSION_TOKEN_COOKIE_NAME = `${process.env.NODE_ENV === "production" ? "__Secure-" : ""}authjs.session-token`

/**
 * 資料庫的 sessions.sessionToken 只存這個雜湊值（M8）。Auth.js 的 token 是
 * randomUUID（122 位元隨機值），無法靠窮舉反推，不需要加鹽或另外保管金鑰。
 * 凡是以 cookie 值查 sessions 表，都必須先經過這裡。
 */
export function hashSessionToken(sessionToken: string): string {
  return createHash("sha256").update(sessionToken).digest("hex")
}

async function readStreamToken(request: Request) {
  // 只讀取建立串流時 Auth.js 使用的 cookie，不因串流活動延長登入期限。
  const sessionToken = await getToken({
    req: { headers: new Headers({ cookie: request.headers.get("cookie") ?? "" }) },
    cookieName: SESSION_TOKEN_COOKIE_NAME,
    raw: true
  })
  return sessionToken
}

export async function getUserStreamSessionCheck(request: Request, userId: string) {
  const token = await readStreamToken(request)
  const sessionToken = token ? hashSessionToken(token) : null
  return async () => {
    if (!sessionToken) return false
    const session = await prisma.session.findUnique({
      where: { sessionToken, userId },
      select: { expires: true }
    })
    return Boolean(session && session.expires.getTime() > Date.now())
  }
}

/**
 * SSE 串流的持續授權檢查：串流建立後權限可能被管理員收回（降權、移除課程存取、
 * 刪除帳號），因此每次推送前都回資料庫重查登入狀態、角色、權限覆寫與課程存取
 * 限制，而不是只信任建立串流當下的檢查結果。
 * courseId 為 null 時僅檢查工作人員身分；有值時一併檢查課程存取。
 * requiredPermission 有值時，一般使用者還必須持續保有該權限鍵（例如點名 QR
 * 串流等同持續發行 QR Code，需 session_open 未被收回）。
 */
export async function getStaffStreamSessionCheck(
  request: Request,
  userId: string,
  courseId: string | null,
  requiredPermission?: PermissionKey
) {
  const sessionToken = await readStreamToken(request)

  return async () => {
    if (!sessionToken) return false
    const session = await prisma.session.findUnique({
      where: { sessionToken: hashSessionToken(sessionToken), userId },
      select: {
        expires: true,
        user: {
          select: {
            role: true,
            courseAccessRestricted: true,
            courseAccess: { select: { courseId: true } },
            permissionOverrides: { select: { key: true, allowed: true } }
          }
        }
      }
    })
    if (!session || session.expires.getTime() <= Date.now()) return false
    const { role, courseAccessRestricted, courseAccess, permissionOverrides } = session.user
    if (role === "admin") return true
    if (role !== "user") return false
    if (requiredPermission) {
      const permissions = resolveEffectivePermissions(
        "user",
        sanitizePermissionOverrides(permissionOverrides ?? [])
      )
      if (!permissions[requiredPermission]) return false
    }
    if (courseId === null) return true
    const restrictedCourseIds = courseAccessRestricted
      ? (courseAccess ?? []).map((row) => row.courseId)
      : null
    return canAccessCourse(restrictedCourseIds, courseId)
  }
}
