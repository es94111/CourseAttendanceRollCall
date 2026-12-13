import { ApiRouteError, handleRouteError, json, requireAdmin } from "@/lib/api"
import { withAuditTransaction } from "@/lib/audit"
import { prisma } from "@/lib/prisma"

// 管理員撤銷某帳號的全部 database session（M1）：帳號被盜、離職或權限收回時，
// 僅改角色／密碼不足以踢掉已登入的 session，必須能一次刪除該帳號所有 session。
// 撤銷自己的 session 也允許（等同登出所有裝置）；刪除帳號本身仍走 DELETE /api/users/[id]。
export async function DELETE(_request: Request, props: any) {
  const params = await props.params
  const guard = await requireAdmin("DELETE")
  if ("response" in guard) return guard.response
  try {
    const result = await withAuditTransaction(async (tx, audit) => {
      const target = await tx.user.findUnique({
        where: { id: params.id },
        select: { id: true, email: true, name: true, role: true }
      })
      if (!target) throw new ApiRouteError("使用者不存在", 404)
      const deleted = await tx.session.deleteMany({ where: { userId: target.id } })
      await audit({
        eventType: "session_revoke",
        actorId: guard.user.id,
        actorEmail: guard.user.email ?? "",
        target: {
          userId: target.id,
          userEmail: target.email,
          userName: target.name,
          userRole: target.role,
          revokedSessions: deleted.count
        }
      })
      return { revokedSessions: deleted.count }
    })
    return json({ message: "已撤銷該使用者的全部 Session", ...result })
  } catch (cause) {
    return handleRouteError(cause)
  }
}

// 僅供管理後台查詢撤銷前的 session 數量（不回傳 token 本身）。
export async function GET(_request: Request, props: any) {
  const params = await props.params
  const guard = await requireAdmin("GET")
  if ("response" in guard) return guard.response
  try {
    const target = await prisma.user.findUnique({
      where: { id: params.id },
      select: { id: true, email: true }
    })
    if (!target) return json({ error: "使用者不存在" }, { status: 404 })
    // 只計未過期的 session：已過期的 session 本來就無法再用，計入會讓
    // 管理員誤以為還有活躍登入待撤銷。
    const activeSessions = await prisma.session.count({
      where: { userId: target.id, expires: { gt: new Date() } }
    })
    return json({ userId: target.id, userEmail: target.email, activeSessions })
  } catch (cause) {
    return handleRouteError(cause)
  }
}
