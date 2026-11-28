import type { Prisma, UserRole } from "@prisma/client"
import { ApiRouteError } from "@/lib/api"
import { type AuditRecorder, withAuditTransaction } from "@/lib/audit"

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

export async function assertAdminRemains(
  tx: Prisma.TransactionClient,
  targetRole: UserRole | undefined,
  message = "系統至少需保留 1 位管理員，無法刪除"
) {
  if (targetRole === "admin" && (await tx.user.count({ where: { role: "admin" } })) <= 1) {
    throw new ApiRouteError(message, 409)
  }
}
