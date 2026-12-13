import { withAdminUserTransaction } from "@/lib/admin-users"
import { ApiRouteError, handleRouteError, json, parseJson, requireAdmin } from "@/lib/api"
import {
  PERMISSION_KEYS,
  type PermissionOverrides,
  resolveEffectivePermissions,
  sanitizePermissionOverrides
} from "@/lib/permissions"
import { getClientIpMetadata } from "@/lib/request-ip"
import { userPermissionsSchema } from "@/lib/validation"

/**
 * 管理員專用：設定某位一般使用者（user 角色）的細粒度權限覆寫與課程存取限制。
 * - 僅 admin 可呼叫（requireAdmin＋交易內重查），使用者無法修改任何人的權限（含自己）。
 * - 目標必須是 user 角色：admin 全權、student 無後台權限，設定覆寫對兩者都無意義。
 * - permissions 為逐鍵覆寫：true／false 寫入覆寫、null 清除覆寫回到預設、未出現不變。
 * - courseIds 為完整取代的授權清單（清單內必須都是存在的課程）；restricted 表示
 *   是否啟用課程存取限制（未傳時以「清單非空」推論）：restricted=true 且清單為空
 *   ＝看不到任何課程；restricted=false 時清單一併清空、回到不限。
 * - 受限狀態存於 User.courseAccessRestricted 旗標，不由清單列數推論：授權課程被
 *   刪除而 cascade 清空清單時，限制不會被意外解除。
 * - 覆寫、清單、旗標與稽核在同一交易內完成，稽核失敗時整筆設定回滾。
 */
export async function PUT(request: Request, props: any) {
  const params = await props.params
  const guard = await requireAdmin("PUT")
  if ("response" in guard) return guard.response
  const parsed = await parseJson(request, userPermissionsSchema)
  if ("response" in parsed) return parsed.response
  try {
    const result = await withAdminUserTransaction(guard.user.id, async (tx, audit) => {
      const target = await tx.user.findUnique({
        where: { id: params.id },
        select: { id: true, email: true, role: true, courseAccessRestricted: true }
      })
      if (!target) throw new ApiRouteError("使用者不存在", 404)
      if (target.role !== "user") throw new ApiRouteError("僅可設定一般使用者的權限", 400)

      const nextRestricted = parsed.data.restricted ?? parsed.data.courseIds.length > 0
      const requestedCourseIds = nextRestricted ? [...new Set(parsed.data.courseIds)] : []
      if (requestedCourseIds.length > 0) {
        const existingCourses = await tx.course.findMany({
          where: { id: { in: requestedCourseIds } },
          select: { id: true }
        })
        if (existingCourses.length !== requestedCourseIds.length) {
          throw new ApiRouteError("課程不存在", 404)
        }
      }

      const oldOverrideRows = await tx.userPermission.findMany({
        where: { userId: params.id },
        select: { key: true, allowed: true }
      })
      const oldAccessRows = await tx.courseAccess.findMany({
        where: { userId: params.id },
        select: { courseId: true }
      })
      const oldOverrides = sanitizePermissionOverrides(oldOverrideRows)
      const oldCourseIds = oldAccessRows.map((row) => row.courseId)

      const nextOverrides: PermissionOverrides = { ...oldOverrides }
      for (const key of PERMISSION_KEYS) {
        const value = parsed.data.permissions[key]
        if (value === undefined) continue
        if (value === null) {
          await tx.userPermission.deleteMany({ where: { userId: params.id, key } })
          delete nextOverrides[key]
        } else {
          await tx.userPermission.upsert({
            where: { userId_key: { userId: params.id, key } },
            create: { userId: params.id, key, allowed: value },
            update: { allowed: value }
          })
          nextOverrides[key] = value
        }
      }

      await tx.courseAccess.deleteMany({ where: { userId: params.id } })
      if (requestedCourseIds.length > 0) {
        await tx.courseAccess.createMany({
          data: requestedCourseIds.map((courseId) => ({ userId: params.id, courseId }))
        })
      }
      await tx.user.update({
        where: { id: params.id },
        data: { courseAccessRestricted: nextRestricted }
      })

      await audit({
        eventType: "user_permissions_update",
        actorId: guard.user.id,
        actorEmail: guard.user.email ?? "",
        target: { userId: target.id, userEmail: target.email },
        oldValue: {
          overrides: oldOverrides,
          restricted: target.courseAccessRestricted,
          courseIds: oldCourseIds
        },
        newValue: {
          overrides: nextOverrides,
          restricted: nextRestricted,
          courseIds: requestedCourseIds
        },
        ipAddress: getClientIpMetadata(request.headers).ipAddress,
        userAgent: request.headers.get("user-agent")
      })

      return {
        userId: target.id,
        overrides: nextOverrides,
        permissions: resolveEffectivePermissions("user", nextOverrides),
        restrictedCourseIds: nextRestricted ? requestedCourseIds : null
      }
    })
    return json({ message: "權限已更新", ...result })
  } catch (cause) {
    return handleRouteError(cause)
  }
}
