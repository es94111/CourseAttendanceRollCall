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

type ActorScopeDb = Pick<Prisma.TransactionClient, "user">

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
