import {
  type PermissionMap,
  type PermissionOverrides,
  resolveEffectivePermissions,
  sanitizePermissionOverrides
} from "@/lib/permission-keys"
import { prisma } from "@/lib/prisma"
import type { UserRole } from "@/types"

export * from "@/lib/permission-keys"

export interface StaffPermissionContext {
  permissions: PermissionMap
  overrides: PermissionOverrides
  /** null = 未受限制；陣列 = 僅能存取這些課程 */
  restrictedCourseIds: string[] | null
}

/** 計算有效權限與課程存取限制所需的使用者欄位。 */
export const STAFF_CONTEXT_SELECT = {
  courseAccessRestricted: true,
  permissionOverrides: { select: { key: true, allowed: true } },
  courseAccess: { select: { courseId: true } }
} as const

export interface StaffContextRow {
  courseAccessRestricted: boolean
  permissionOverrides: Array<{ key: string; allowed: boolean }>
  courseAccess: Array<{ courseId: string }>
}

/** 由角色與資料庫列計算有效權限與課程存取限制（admin 全權／不限）。 */
export function resolveStaffPermissionContext(
  role: UserRole | string | null | undefined,
  row: StaffContextRow | null | undefined
): StaffPermissionContext {
  if (role === "admin") {
    return {
      permissions: resolveEffectivePermissions("admin"),
      overrides: {},
      restrictedCourseIds: null
    }
  }
  if (role !== "user") {
    return {
      permissions: resolveEffectivePermissions("student"),
      overrides: {},
      restrictedCourseIds: []
    }
  }
  const overrides = sanitizePermissionOverrides(row?.permissionOverrides ?? [])
  return {
    permissions: resolveEffectivePermissions("user", overrides),
    overrides,
    // 受限與否只看獨立旗標：授權課程全被刪除時仍維持受限（看不到任何課程），
    // 不會因清單列被 cascade 清空而意外變成不限。
    restrictedCourseIds: row?.courseAccessRestricted
      ? (row.courseAccess ?? []).map((item) => item.courseId)
      : null
  }
}

/** 從資料庫載入某位使用者的有效權限與課程存取限制（admin 直接回傳全權／不限）。 */
export async function loadStaffPermissionContext(
  userId: string,
  role: UserRole | string | null | undefined
): Promise<StaffPermissionContext> {
  if (role !== "user") return resolveStaffPermissionContext(role, null)
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: STAFF_CONTEXT_SELECT
  })
  return resolveStaffPermissionContext(role, user)
}
