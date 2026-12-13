import type { Prisma, UserRole } from "@prisma/client"
import { type ActorScope, assertActorScope, lockActorUserRow } from "@/lib/actor-scope"
import { ApiRouteError } from "@/lib/api"
import { type AuditRecorder, withAuditTransaction } from "@/lib/audit"
import type { PermissionKey } from "@/lib/permissions"
import { prisma } from "@/lib/prisma"

// 所有可能減少管理員人數的入口都在可序列化交易內重查權限與人數。
// 與其他異動衝突時，withAuditTransaction 會重新執行整筆已回滾的交易。
// 但 Serializable 並非萬靈丹（E-B2）：並行降權是單向讀寫反依賴，不會
// 以 40001 中止；真正的序列化靠 lockActorUserRow 先鎖操作者列再讀角色。
export function withAdminUserTransaction<T>(
  actorId: string,
  run: (tx: Prisma.TransactionClient, audit: AuditRecorder) => Promise<T>
) {
  return withAuditTransaction(
    async (tx, audit) => {
      // 先鎖操作者列再讀角色（E-B2）：見 lockActorUserRow 註解。鎖列後
      // 再讀到的角色必為取鎖當下已提交的最新值，並行降權無法在本交易
      // 讀取與寫入之間提交。
      if (!(await lockActorUserRow(tx, actorId))) throw new ApiRouteError("權限不足", 403)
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
 * 重查前先由 assertActorScope 以 lockActorUserRow 鎖定操作者列（E-B2），
 * 與 withAdminUserTransaction 同法處理；單靠 Serializable 不足以擋下
 * 單向讀寫反依賴的並行降權。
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

/**
 * 執行前重讀管理員角色（E L3）：Ragic 管理員路由會呼叫外部 Ragic API
 * 或長時間處理同步工作，不適合把整段工作包進可序列化交易
 *（withAdminUserTransaction 會在外部呼叫期間一直持有交易與列鎖）。
 * 折衷做法是在實際執行前一刻重新讀一次角色：路由層 requireAdmin
 * 的快照與執行之間的降權仍有一個小窗口，但比只憑開頭快照好得多；
 * 真正的寫入（finalize／重試佇列）發生在重讀之後的同一請求內。
 * 回傳 false 表示操作者已不是管理員或不存在，呼叫端一律回 403。
 */
export async function recheckAdminRole(actorId: string): Promise<boolean> {
  const fresh = await prisma.user.findUnique({
    where: { id: actorId },
    select: { role: true }
  })
  return fresh?.role === "admin"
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
