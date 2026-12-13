import { withAdminUserTransaction } from "@/lib/admin-users"
import { ApiRouteError, handleRouteError, json, requireAdmin } from "@/lib/api"

// 管理員撤銷某帳號的全部 database session（M1）：帳號被盜、離職或權限收回時，
// 僅改角色／密碼不足以踢掉已登入的 session，必須能一次刪除該帳號所有 session。
// 撤銷自己的 session 也允許（等同登出所有裝置）；刪除帳號本身仍走 DELETE /api/users/[id]。
export async function DELETE(_request: Request, props: any) {
  const params = await props.params
  const guard = await requireAdmin("DELETE")
  if ("response" in guard) return guard.response
  try {
    // 第五輪阻擋項：之前這裡只有路由層 requireAdmin("DELETE") 快照，
    // 交易是裸 withAuditTransaction——被並行降權的管理員仍可在降權
    // 提交後撤銷任意帳號的全部 session。改走 withAdminUserTransaction，
    // 與 users/[id]/role、users/[id]、users/[id]/permissions 一致：
    // 交易內先以 FOR UPDATE 鎖操作者列再重查角色（E-B2）。
    const result = await withAdminUserTransaction(guard.user.id, async (tx, audit) => {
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
    // 與 DELETE 同理：計數端點之前也只有路由層快照，被降權的管理員
    // 仍可查詢任意帳號的活躍 session 數。讀數也在同一交易內重查角色。
    const result = await withAdminUserTransaction(guard.user.id, async (tx) => {
      const target = await tx.user.findUnique({
        where: { id: params.id },
        select: { id: true, email: true }
      })
      if (!target) throw new ApiRouteError("使用者不存在", 404)
      // 只計未過期的 session：已過期的 session 本來就無法再用，計入會讓
      // 管理員誤以為還有活躍登入待撤銷。
      const activeSessions = await tx.session.count({
        where: { userId: target.id, expires: { gt: new Date() } }
      })
      return { userId: target.id, userEmail: target.email, activeSessions }
    })
    return json(result)
  } catch (cause) {
    return handleRouteError(cause)
  }
}
