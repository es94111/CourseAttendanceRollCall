import { assertAdminRemains, withAdminUserTransaction } from "@/lib/admin-users"
import { ApiRouteError, error, handleRouteError, json, requireAdmin } from "@/lib/api"

export async function DELETE(_request: Request, props: any) {
  const params = await props.params
  const guard = await requireAdmin("DELETE")
  if ("response" in guard) return guard.response
  if (guard.user.id === params.id) return error("不可刪除自己", 400)
  try {
    // 刪除與稽核同一交易：稽核失敗時帳號仍會保留，不會出現無紀錄的刪除。
    await withAdminUserTransaction(guard.user.id, async (tx, audit) => {
      const existing = await tx.user.findUnique({ where: { id: params.id } })
      if (!existing) throw new ApiRouteError("使用者不存在", 404)
      await assertAdminRemains(tx, existing.role)
      await audit({
        eventType: "delete_user",
        actorId: guard.user.id,
        actorEmail: guard.user.email ?? "",
        target: {
          userId: existing.id,
          userEmail: existing.email,
          userName: existing.name,
          userRole: existing.role
        }
      })
      await tx.user.delete({ where: { id: existing.id } })
    })
    return json({ message: "使用者已刪除" })
  } catch (cause) {
    return handleRouteError(cause)
  }
}
