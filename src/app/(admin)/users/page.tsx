import { UserRoleManager } from "@/components/admin/UserRoleManager"
import { PageHeader } from "@/components/shared/PageHeader"
import { auth } from "@/lib/auth"
import { getPreferences } from "@/lib/i18n-server"
import { prisma } from "@/lib/prisma"

export default async function UsersPage() {
  const { t } = await getPreferences()
  const session = await auth()
  const users = await prisma.user.findMany({ orderBy: { createdAt: "desc" } })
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
          name: user.name,
          role: user.role
        }))}
      />
    </main>
  )
}
