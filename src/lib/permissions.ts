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

/** 從資料庫載入某位使用者的有效權限與課程存取限制（admin 直接回傳全權／不限）。 */
export async function loadStaffPermissionContext(
  userId: string,
  role: UserRole | string | null | undefined
): Promise<StaffPermissionContext> {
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
  const [overrideRows, accessRows] = await Promise.all([
    prisma.userPermission.findMany({
      where: { userId },
      select: { key: true, allowed: true }
    }),
    prisma.courseAccess.findMany({ where: { userId }, select: { courseId: true } })
  ])
  const overrides = sanitizePermissionOverrides(overrideRows)
  return {
    permissions: resolveEffectivePermissions("user", overrides),
    overrides,
    restrictedCourseIds: accessRows.length > 0 ? accessRows.map((row) => row.courseId) : null
  }
}
