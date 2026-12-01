import type { Prisma, UserRole } from "@prisma/client"
import { ApiRouteError } from "@/lib/api"
import { type AuditRecorder, withAuditTransaction } from "@/lib/audit"
import {
  type PermissionKey,
  resolveEffectivePermissions,
  sanitizePermissionOverrides
} from "@/lib/permissions"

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
 */
export function withPermissionTransaction<T>(
  actorId: string,
  permissionKey: PermissionKey,
  run: (tx: Prisma.TransactionClient, audit: AuditRecorder) => Promise<T>
) {
  return withAuditTransaction(
    async (tx, audit) => {
      const actor = await tx.user.findUnique({
        where: { id: actorId },
        select: { role: true }
      })
      if (!actor) throw new ApiRouteError("權限不足", 403)
      if (actor.role !== "admin") {
        const overrideRows = await tx.userPermission.findMany({
          where: { userId: actorId },
          select: { key: true, allowed: true }
        })
        const effective = resolveEffectivePermissions(
          actor.role,
          sanitizePermissionOverrides(overrideRows)
        )
        if (!effective[permissionKey]) throw new ApiRouteError("權限不足", 403)
      }
      return run(tx, audit)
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
