"use client"

import { useRouter } from "next/navigation"
import { useMemo, useState, useTransition } from "react"
import { Dialog } from "@/components/shared/Dialog"
import { usePreferences } from "@/components/shared/PreferencesProvider"
import { useToast } from "@/components/shared/ToastProvider"

interface UserRow {
  id: string
  email: string
  name: string | null
  role: "admin" | "student"
}

export function UserRoleManager({
  users,
  currentUserId
}: {
  users: UserRow[]
  currentUserId: string
}) {
  const router = useRouter()
  const { t, apiErrorMessage } = usePreferences()
  const { showToast } = useToast()
  const [error, setError] = useState("")
  const [query, setQuery] = useState("")
  const [roleFilter, setRoleFilter] = useState("all")
  const [pendingChange, setPendingChange] = useState<{
    user: UserRow
    role: "admin" | "student"
  } | null>(null)
  const [pendingDelete, setPendingDelete] = useState<UserRow | null>(null)
  const [isPending, startTransition] = useTransition()

  const adminCount = useMemo(() => users.filter((user) => user.role === "admin").length, [users])

  const filteredUsers = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return users.filter((user) => {
      const matchesQuery =
        !needle ||
        user.email.toLowerCase().includes(needle) ||
        (user.name ?? "").toLowerCase().includes(needle)
      const matchesRole = roleFilter === "all" || user.role === roleFilter
      return matchesQuery && matchesRole
    })
  }, [query, roleFilter, users])

  function isLastAdmin(user: UserRow) {
    return user.role === "admin" && adminCount <= 1
  }

  async function updateRole() {
    if (!pendingChange) return
    setError("")
    const response = await fetch(`/api/users/${pendingChange.user.id}/role`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: pendingChange.role })
    })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) {
      setError(apiErrorMessage(body, "角色更新失敗", "Failed to update the role"))
      return
    }
    showToast(t("使用者角色已更新", "User role updated"), "success")
    setPendingChange(null)
    startTransition(() => router.refresh())
  }

  async function deleteUser() {
    if (!pendingDelete) return
    setError("")
    const response = await fetch(`/api/users/${pendingDelete.id}`, { method: "DELETE" })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) {
      setError(apiErrorMessage(body, "刪除使用者失敗", "Failed to delete the user"))
      return
    }
    showToast(t("使用者已刪除", "User deleted"), "success")
    setPendingDelete(null)
    startTransition(() => router.refresh())
  }

  return (
    <section className="panel">
      <div className="toolbar">
        <input
          placeholder={t("搜尋 Email 或姓名", "Search email or name")}
          aria-label={t("搜尋使用者", "Search users")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <select
          aria-label={t("角色篩選", "Role filter")}
          value={roleFilter}
          onChange={(event) => setRoleFilter(event.target.value)}
        >
          <option value="all">{t("全部角色", "All roles")}</option>
          <option value="admin">admin</option>
          <option value="student">student</option>
        </select>
        <span className="text-muted">
          {t(`目前管理員 ${adminCount} 位`, `${adminCount} administrators`)}
        </span>
      </div>
      {error && <p style={{ color: "var(--color-error-text)" }}>{error}</p>}
      {filteredUsers.length === 0 ? (
        <div className="empty-state">{t("沒有符合條件的使用者", "No users match")}</div>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Email</th>
              <th>{t("姓名", "Name")}</th>
              <th>{t("角色", "Role")}</th>
              <th>{t("操作", "Actions")}</th>
            </tr>
          </thead>
          <tbody>
            {filteredUsers.map((user) => {
              const isSelf = user.id === currentUserId
              const lastAdmin = isLastAdmin(user)
              const deleteDisabled = isPending || isSelf || lastAdmin
              const deleteTitle = isSelf
                ? t("不可刪除自己", "You cannot delete yourself")
                : lastAdmin
                  ? t("系統至少需保留 1 位管理員", "At least one administrator must remain")
                  : ""
              return (
                <tr key={user.id}>
                  <td>{user.email}</td>
                  <td>{user.name ?? "-"}</td>
                  <td>
                    <select
                      value={user.role}
                      disabled={isPending || isSelf || lastAdmin}
                      onChange={(event) =>
                        setPendingChange({ user, role: event.target.value as "admin" | "student" })
                      }
                    >
                      <option value="student">student</option>
                      <option value="admin">admin</option>
                    </select>
                    {isSelf && (
                      <span style={{ marginLeft: 8 }}>
                        {t("不可修改自身", "Cannot change yourself")}
                      </span>
                    )}
                    {!isSelf && lastAdmin && (
                      <span style={{ marginLeft: 8 }}>
                        {t("最後一位管理員", "Last administrator")}
                      </span>
                    )}
                  </td>
                  <td>
                    <button
                      className="btn secondary"
                      type="button"
                      disabled={deleteDisabled}
                      title={deleteTitle}
                      onClick={() => setPendingDelete(user)}
                    >
                      {t("刪除", "Delete")}
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      <Dialog
        title={t("確認角色變更", "Confirm role change")}
        open={pendingChange !== null}
        onClose={() => setPendingChange(null)}
      >
        <p>
          {t(
            `將 ${pendingChange?.user.email ?? ""} 的角色改為 ${pendingChange?.role ?? ""}。此操作會影響後台權限。`,
            `Change the role of ${pendingChange?.user.email ?? ""} to ${pendingChange?.role ?? ""}. This affects admin permissions.`
          )}
        </p>
        <div className="toolbar dialog-actions">
          <button
            className="btn secondary"
            type="button"
            disabled={isPending}
            onClick={() => setPendingChange(null)}
          >
            {t("取消", "Cancel")}
          </button>
          <button className="btn" type="button" disabled={isPending} onClick={updateRole}>
            {t("確認變更", "Change role")}
          </button>
        </div>
      </Dialog>
      <Dialog
        title={t("確認刪除使用者", "Confirm user deletion")}
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
      >
        <p>
          {t(
            `確定要刪除 ${pendingDelete?.email ?? ""}？此操作會移除其登入帳號與 OAuth 連結，並保留其過往點名 Session 與稽核紀錄（操作者欄位將顯示為已刪除）。`,
            `Delete ${pendingDelete?.email ?? ""}? This removes their sign-in account and OAuth links, while keeping their past roll-call sessions and audit records (the actor will show as deleted).`
          )}
        </p>
        <div className="toolbar dialog-actions">
          <button
            className="btn secondary"
            type="button"
            disabled={isPending}
            onClick={() => setPendingDelete(null)}
          >
            {t("取消", "Cancel")}
          </button>
          <button className="btn" type="button" disabled={isPending} onClick={deleteUser}>
            {t("確認刪除", "Delete")}
          </button>
        </div>
      </Dialog>
    </section>
  )
}
