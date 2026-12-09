import type { Prisma, UserRole } from "@prisma/client"
import { type ActorScope, assertActorScope } from "@/lib/actor-scope"
import { ApiRouteError } from "@/lib/api"
import { type AuditRecorder, withAuditTransaction } from "@/lib/audit"
import type { PermissionKey } from "@/lib/permissions"

// 所有可能減少管理員人數的入口都在可序列化交易內重查權限與人數。
// 與其他異動衝突時，withAuditTransaction 會重新執行整筆已回滾的交易。
export function withAdminUserTransaction<T>(
  actorId: string,
  run: (tx: Prisma.TransactionClient, audit: AuditRecorder) => Promise<T>
) {
  return withAuditTransaction(
    async (tx, audit) => {
      const actor = await tx.user.findUnique({ where: { id: actorId }, select: { role: true } })
      if (actor?.role !== "admin") throw new ApiRouteError("權限不足", 403)
      return run(tx, audit)
    },
    { isolationLevel: "Serializable" }
  )
}

/**
 * 與 withAdminUserTransaction 相同的交易保護，但授權條件改為「具備指定權限鍵」：
 * 在可序列化交易內重查操作者的角色與權限覆寫（admin 全權、user 依有效權限），
 * 避免路由層檢查與實際異動之間被並行收回權限（TOCTOU）。
 *
 * 回呼的第三個參數是交易當下的課程存取範圍：需要比對課程範圍的異動必須用它，
 * 不可沿用路由層守衛在請求開頭讀到的清單。
 */
export function withPermissionTransaction<T>(
  actor: { id: string; email?: string | null },
  permissionKey: PermissionKey,
  run: (tx: Prisma.TransactionClient, audit: AuditRecorder, scope: ActorScope) => Promise<T>
) {
  return withAuditTransaction(
    async (tx, audit) => {
      const scope = await assertActorScope(tx, actor, { permission: permissionKey })
      return run(tx, audit, scope)
    },
    { isolationLevel: "Serializable" }
  )
}

export async function assertAdminRemains(
  tx: Prisma.TransactionClient,
  targetRole: UserRole | undefined,
  message = "系統至少需保留 1 位管理員，無法刪除"
) {
  if (targetRole === "admin" && (await tx.user.count({ where: { role: "admin" } })) <= 1) {
    throw new ApiRouteError(message, 409)
  }
}
