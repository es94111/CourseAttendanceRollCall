import { assertAdminRemains, withAdminUserTransaction } from "@/lib/admin-users"
import { ApiRouteError, error, handleRouteError, json, parseJson, requireAdmin } from "@/lib/api"
import { roleSchema } from "@/lib/validation"

export async function PUT(request: Request, props: any) {
  const params = await props.params
  const guard = await requireAdmin("PUT")
  if ("response" in guard) return guard.response
  if (guard.user.id === params.id) return error("不可修改自身角色", 400)
  const parsed = await parseJson(request, roleSchema)
  if ("response" in parsed) return parsed.response
  try {
    // 角色異動與稽核在同一交易：稽核寫不進去就不會留下已改權限卻沒有紀錄的情況。
    await withAdminUserTransaction(guard.user.id, async (tx, audit) => {
      const existing = await tx.user.findUnique({ where: { id: params.id } })
      if (!existing) throw new ApiRouteError("使用者不存在", 404)
      if (parsed.data.role !== "admin") {
        await assertAdminRemains(tx, existing.role, "系統至少需保留 1 位管理員，無法降權")
      }
      await tx.user.update({ where: { id: params.id }, data: { role: parsed.data.role } })
      if (existing.role === "admin" && parsed.data.role !== "admin") {
        await tx.rollCallHandoff.deleteMany({ where: { issuerId: params.id } })
      }
      await audit({
        eventType: "role_change",
        actorId: guard.user.id,
        actorEmail: guard.user.email ?? "",
        target: { userId: params.id },
        oldValue: { role: existing.role },
        newValue: { role: parsed.data.role }
      })
    })
    return json({ message: "角色已更新" })
  } catch (cause) {
    return handleRouteError(cause)
  }
}
