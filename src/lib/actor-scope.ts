import type { Prisma } from "@prisma/client"
import { ApiRouteError } from "@/lib/api"
import {
  canAccessCourse,
  type PermissionKey,
  resolveStaffPermissionContext,
  STAFF_CONTEXT_SELECT,
  type StaffPermissionContext
} from "@/lib/permissions"

// 路由層的守衛（requirePermission／courseAccessError）是在請求一開始讀取權限。
// 從那一刻到實際寫入之間，管理員可能已經收回這位操作者的權限鍵或課程存取；若異動
// 只憑開頭那份快照就會照常生效。因此每筆後台異動都在自己的交易內重新讀取一次，
// 以交易當下的權限為準：收回權限一旦提交，之後才進入交易的異動一律被擋下。

type ActorScopeDb = Pick<Prisma.TransactionClient, "user" | "$queryRaw">

/**
 * 以 SELECT ... FOR UPDATE 鎖定操作者的 user 列（E-B2）：交易內重查若只用
 * findUnique，Serializable 的 SSI 只在雙向讀寫反依賴時才回滾；並行降權／
 * 收回權限是單向反依賴，不會以 40001 中止，重查讀到的舊角色仍可寫入。
 * 先鎖列再讀：並行降權交易更新同一列時會阻塞到本交易結束（或反過來），
 * 兩筆交易按取鎖先後序列化，後者讀到已降權的角色。回傳 false 表示
 * 使用者不存在，呼叫端一律視為權限不足。
 * 鎖順序固定為「使用者列最先」：assertActorScope 在每筆交易內都是第一
 * 個取鎖者，之後才是課程／場次鎖，不引進新的死鎖環（對稱管理員互降
 * 權時 Postgres 會以 40P01 中止其中一方，由 withAuditTransaction 重試）。
 */
export async function lockActorUserRow(
  tx: Pick<Prisma.TransactionClient, "$queryRaw">,
  actorId: string
): Promise<boolean> {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "users" WHERE "id" = ${actorId} FOR UPDATE
  `
  return Boolean(row)
}

export interface ActorScope {
  role: "admin" | "user"
  permissions: StaffPermissionContext["permissions"]
  /** null = 未受限制；陣列 = 僅能存取這些課程（交易當下的清單） */
  restrictedCourseIds: string[] | null
}

export interface ActorScopeRequirement {
  /** 這筆異動需要的權限鍵 */
  permission?: PermissionKey
  /** 這筆異動所屬的課程；操作者必須仍可存取 */
  courseId?: string | null
  /**
   * 課程已不在可存取範圍時的訊息。預設與路由層的「課程不存在」相同，讓受限使用者
   * 無法分辨課程是不存在還是自己無權存取。
   */
  courseNotFoundMessage?: string
}

/**
 * 在交易內重新確認操作者仍是後台工作人員、仍具備指定權限鍵、仍可存取指定課程，
 * 並回傳交易當下的課程存取範圍供後續檢查使用。任何一項不成立即拋出 ApiRouteError，
 * 讓整筆交易回滾。
 */
export async function assertActorScope(
  tx: ActorScopeDb,
  actor: { id: string; email?: string | null },
  requirement: ActorScopeRequirement = {}
): Promise<ActorScope> {
  // 先鎖操作者列再讀角色與權限（E-B2）：見 lockActorUserRow 註解。
  // 不存在的使用者直接視為權限不足，不再往下讀。
  if (!(await lockActorUserRow(tx, actor.id))) {
    throw new ApiRouteError("權限不足", 403, {
      code: "FORBIDDEN",
      userId: actor.id,
      userEmail: actor.email ?? undefined
    })
  }
  const row = await tx.user.findUnique({
    where: { id: actor.id },
    select: { role: true, ...STAFF_CONTEXT_SELECT }
  })
  const identity = { userId: actor.id, userEmail: actor.email ?? undefined }
  if (!row || (row.role !== "admin" && row.role !== "user")) {
    throw new ApiRouteError("權限不足", 403, { code: "FORBIDDEN", ...identity })
  }
  const context = resolveStaffPermissionContext(row.role, row)
  if (requirement.permission && !context.permissions[requirement.permission]) {
    throw new ApiRouteError("權限不足", 403, {
      code: "FORBIDDEN",
      ...identity,
      detail: { permission: requirement.permission }
    })
  }
  if (requirement.courseId && !canAccessCourse(context.restrictedCourseIds, requirement.courseId)) {
    throw new ApiRouteError(requirement.courseNotFoundMessage ?? "課程不存在", 404, {
      code: "NOT_FOUND",
      ...identity,
      courseId: requirement.courseId
    })
  }
  return {
    role: row.role,
    permissions: context.permissions,
    restrictedCourseIds: context.restrictedCourseIds
  }
}
