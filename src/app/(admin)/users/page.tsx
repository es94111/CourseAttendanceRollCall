import { redirect } from "next/navigation"
import { UserRoleManager } from "@/components/admin/UserRoleManager"
import { PageHeader } from "@/components/shared/PageHeader"
import { auth } from "@/lib/auth"
import { getPreferences } from "@/lib/i18n-server"
import {
  PERMISSION_KEYS,
  PERMISSION_LABELS,
  type PermissionOverrides,
  sanitizePermissionOverrides,
  USER_DEFAULT_PERMISSIONS
} from "@/lib/permissions"
import { prisma } from "@/lib/prisma"

export default async function UsersPage() {
  const { t } = await getPreferences()
  const session = await auth()
  if (session?.user?.role !== "admin") redirect("/dashboard")
  const [users, overrideRows, accessRows, courses] = await Promise.all([
    prisma.user.findMany({ orderBy: { createdAt: "desc" } }),
    prisma.userPermission.findMany({ select: { userId: true, key: true, allowed: true } }),
    prisma.courseAccess.findMany({ select: { userId: true, courseId: true } }),
    prisma.course.findMany({
      select: { id: true, name: true, status: true },
      orderBy: { createdAt: "desc" }
    })
  ])
  const overridesByUser = new Map<string, PermissionOverrides>()
  for (const row of overrideRows) {
    const current = overridesByUser.get(row.userId) ?? {}
    Object.assign(current, sanitizePermissionOverrides([row]))
    overridesByUser.set(row.userId, current)
  }
  const accessByUser = new Map<string, string[]>()
  for (const row of accessRows) {
    const current = accessByUser.get(row.userId) ?? []
    current.push(row.courseId)
    accessByUser.set(row.userId, current)
  }
  return (
    <main className="shell">
      <PageHeader
        eyebrow={t("系統管理", "System")}
        title={t("使用者權限", "User permissions")}
        description={t(
          "管理登入者的角色；變更權限前請先確認帳號身分。",
          "Manage the roles of signed-in users. Confirm the account's identity before changing permissions."
        )}
      />
      <UserRoleManager
        currentUserId={session?.user.id ?? ""}
        users={users.map((user) => ({
          id: user.id,
          email: user.email,
          name: user.role === "admin" ? null : user.name,
          role: user.role
        }))}
        permissionData={users.map((user) => ({
          userId: user.id,
          overrides: overridesByUser.get(user.id) ?? {},
          restricted: user.courseAccessRestricted,
          courseIds: accessByUser.get(user.id) ?? []
        }))}
        courses={courses.map((course) => ({
          id: course.id,
          name: course.name,
          status: course.status
        }))}
        permissionMeta={PERMISSION_KEYS.map((key) => ({
          key,
          labelZh: PERMISSION_LABELS[key].zh,
          labelEn: PERMISSION_LABELS[key].en,
          defaultAllowed: USER_DEFAULT_PERMISSIONS[key]
        }))}
      />
    </main>
  )
}
