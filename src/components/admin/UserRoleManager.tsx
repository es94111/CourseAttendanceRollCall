"use client"

import { useRouter } from "next/navigation"
import { useMemo, useState, useTransition } from "react"
import { Dialog } from "@/components/shared/Dialog"
import { usePreferences } from "@/components/shared/PreferencesProvider"
import { useToast } from "@/components/shared/ToastProvider"
import type { PermissionKey } from "@/lib/permissions"

type Role = "admin" | "user" | "student"
type OverrideChoice = "default" | "allow" | "deny"

interface UserRow {
  id: string
  email: string
  name: string | null
  role: Role
}

interface UserPermissionData {
  userId: string
  overrides: Partial<Record<PermissionKey, boolean>>
  restricted: boolean
  courseIds: string[]
}

interface CourseOption {
  id: string
  name: string
  status: "active" | "archived"
}

interface PermissionMeta {
  key: PermissionKey
  labelZh: string
  labelEn: string
  defaultAllowed: boolean
}

export function UserRoleManager({
  users,
  currentUserId,
  permissionData,
  courses,
  permissionMeta
}: {
  users: UserRow[]
  currentUserId: string
  permissionData: UserPermissionData[]
  courses: CourseOption[]
  permissionMeta: PermissionMeta[]
}) {
  const router = useRouter()
  const { t, apiErrorMessage } = usePreferences()
  const { showToast } = useToast()
  const [error, setError] = useState("")
  const [query, setQuery] = useState("")
  const [roleFilter, setRoleFilter] = useState("all")
  const [pendingChange, setPendingChange] = useState<{
    user: UserRow
    role: Role
  } | null>(null)
  const [pendingDelete, setPendingDelete] = useState<UserRow | null>(null)
  const [pendingRevoke, setPendingRevoke] = useState<{
    user: UserRow
    activeSessions: number | null
  } | null>(null)
  const [editingUser, setEditingUser] = useState<UserRow | null>(null)
  const [draftChoices, setDraftChoices] = useState<Record<string, OverrideChoice>>({})
  const [draftCourseIds, setDraftCourseIds] = useState<string[]>([])
  const [draftRestricted, setDraftRestricted] = useState(false)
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

  function openPermissionEditor(user: UserRow) {
    const data = permissionData.find((item) => item.userId === user.id)
    const choices: Record<string, OverrideChoice> = {}
    for (const meta of permissionMeta) {
      const override = data?.overrides[meta.key]
      choices[meta.key] = override === undefined ? "default" : override ? "allow" : "deny"
    }
    setDraftChoices(choices)
    setDraftCourseIds(data?.courseIds ?? [])
    setDraftRestricted(data?.restricted ?? false)
    setError("")
    setEditingUser(user)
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

  // 撤銷某帳號的全部 Session（M1 管理後台入口）：帳號被盜、離職或權限收回時，
  // 僅改角色不足以踢掉已登入的 session，必須能一次刪除該帳號所有 session。
  // 先查未過期 session 數再二次確認；撤銷自己的 session 等同登出所有裝置，
  // 對話框會特別提醒。
  async function openRevokeDialog(user: UserRow) {
    setError("")
    const response = await fetch(`/api/users/${user.id}/sessions`)
    const body = await response.json().catch(() => ({}))
    if (!response.ok) {
      setError(apiErrorMessage(body, "查詢 Session 失敗", "Failed to load sessions"))
      return
    }
    setPendingRevoke({
      user,
      activeSessions: typeof body.activeSessions === "number" ? body.activeSessions : null
    })
  }

  async function revokeSessions() {
    if (!pendingRevoke) return
    setError("")
    const response = await fetch(`/api/users/${pendingRevoke.user.id}/sessions`, {
      method: "DELETE"
    })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) {
      setError(apiErrorMessage(body, "撤銷 Session 失敗", "Failed to revoke sessions"))
      return
    }
    showToast(
      t(
        `已撤銷 ${pendingRevoke.user.email} 的 ${body.revokedSessions ?? 0} 個 Session`,
        `Revoked ${body.revokedSessions ?? 0} sessions for ${pendingRevoke.user.email}`
      ),
      "success"
    )
    setPendingRevoke(null)
    startTransition(() => router.refresh())
  }

  async function savePermissions() {
    if (!editingUser) return
    setError("")
    const permissions: Record<string, boolean | null> = {}
    for (const meta of permissionMeta) {
      const choice = draftChoices[meta.key] ?? "default"
      permissions[meta.key] = choice === "default" ? null : choice === "allow"
    }
    const response = await fetch(`/api/users/${editingUser.id}/permissions`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        permissions,
        courseIds: draftCourseIds,
        restricted: draftRestricted
      })
    })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) {
      setError(apiErrorMessage(body, "權限更新失敗", "Failed to update permissions"))
      return
    }
    showToast(t("使用者權限已更新", "User permissions updated"), "success")
    setEditingUser(null)
    startTransition(() => router.refresh())
  }

  function toggleDraftCourse(courseId: string) {
    setDraftCourseIds((current) =>
      current.includes(courseId) ? current.filter((id) => id !== courseId) : [...current, courseId]
    )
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
          <option value="user">user</option>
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
                  <td>{user.role === "admin" ? t("授課者", "Instructor") : (user.name ?? "-")}</td>
                  <td>
                    <select
                      value={user.role}
                      disabled={isPending || isSelf || lastAdmin}
                      onChange={(event) =>
                        setPendingChange({ user, role: event.target.value as Role })
                      }
                    >
                      <option value="student">student</option>
                      <option value="user">user</option>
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
                    <div className="toolbar">
                      {user.role === "user" && !isSelf && (
                        <button
                          className="btn secondary"
                          type="button"
                          disabled={isPending}
                          onClick={() => openPermissionEditor(user)}
                        >
                          {t("細粒度權限", "Permissions")}
                        </button>
                      )}
                      <button
                        className="btn secondary"
                        type="button"
                        disabled={isPending}
                        onClick={() => void openRevokeDialog(user)}
                      >
                        {t("撤銷 Session", "Revoke sessions")}
                      </button>
                      <button
                        className="btn secondary"
                        type="button"
                        disabled={deleteDisabled}
                        title={deleteTitle}
                        onClick={() => setPendingDelete(user)}
                      >
                        {t("刪除", "Delete")}
                      </button>
                    </div>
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
        title={t("確認撤銷 Session", "Confirm session revocation")}
        open={pendingRevoke !== null}
        onClose={() => setPendingRevoke(null)}
      >
        <p>
          {t(
            `確定要撤銷 ${pendingRevoke?.user.email ?? ""} 的全部 Session 嗎？目前未過期 Session ${pendingRevoke?.activeSessions ?? "?"} 個；撤銷後該帳號在所有裝置上都必須重新登入。${pendingRevoke?.user.id === currentUserId ? "這是你自己的帳號，撤銷後你也會立即被登出。" : ""}`,
            `Revoke all sessions for ${pendingRevoke?.user.email ?? ""}? There are ${pendingRevoke?.activeSessions ?? "?"} unexpired sessions; the account will need to sign in again on every device.${pendingRevoke?.user.id === currentUserId ? " This is your own account, so you will be signed out immediately." : ""}`
          )}
        </p>
        <div className="toolbar dialog-actions">
          <button
            className="btn secondary"
            type="button"
            disabled={isPending}
            onClick={() => setPendingRevoke(null)}
          >
            {t("取消", "Cancel")}
          </button>
          <button className="btn" type="button" disabled={isPending} onClick={revokeSessions}>
            {t("確認撤銷", "Revoke sessions")}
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
      <Dialog
        title={t("細粒度權限設定", "Granular permissions")}
        open={editingUser !== null}
        onClose={() => setEditingUser(null)}
      >
        <p>
          {t(
            `設定 ${editingUser?.email ?? ""} 的個別權限與可存取課程。每項權限可設為「預設」（依角色預設值）、「允許」或「拒絕」。`,
            `Configure individual permissions and course access for ${editingUser?.email ?? ""}. Each permission can follow the role default, be allowed, or be denied.`
          )}
        </p>
        <table>
          <thead>
            <tr>
              <th>{t("權限", "Permission")}</th>
              <th>{t("設定", "Setting")}</th>
            </tr>
          </thead>
          <tbody>
            {permissionMeta.map((meta) => (
              <tr key={meta.key}>
                <td>{t(meta.labelZh, meta.labelEn)}</td>
                <td>
                  <select
                    aria-label={t(meta.labelZh, meta.labelEn)}
                    value={draftChoices[meta.key] ?? "default"}
                    onChange={(event) =>
                      setDraftChoices((current) => ({
                        ...current,
                        [meta.key]: event.target.value as OverrideChoice
                      }))
                    }
                  >
                    <option value="default">
                      {t(
                        `預設（${meta.defaultAllowed ? "允許" : "拒絕"}）`,
                        `Default (${meta.defaultAllowed ? "allow" : "deny"})`
                      )}
                    </option>
                    <option value="allow">{t("允許", "Allow")}</option>
                    <option value="deny">{t("拒絕", "Deny")}</option>
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <h3>{t("可存取課程", "Accessible courses")}</h3>
        <label style={{ display: "block" }}>
          <input
            type="checkbox"
            checked={draftRestricted}
            onChange={(event) => setDraftRestricted(event.target.checked)}
          />{" "}
          {t("限制可存取課程", "Restrict accessible courses")}
        </label>
        <p className="text-muted">
          {t(
            "未啟用限制時可存取全部課程；啟用後僅能存取勾選的課程（未勾選任何課程＝看不到任何課程）。限制不會因授權課程被刪除而自動解除。",
            "Without the restriction the user can access all courses. When enabled, only the selected courses are accessible (selecting none means no course is accessible). The restriction is not lifted automatically when a granted course is deleted."
          )}
        </p>
        <div>
          {courses.map((course) => (
            <label key={course.id} style={{ display: "block" }}>
              <input
                type="checkbox"
                disabled={!draftRestricted}
                checked={draftCourseIds.includes(course.id)}
                onChange={() => toggleDraftCourse(course.id)}
              />{" "}
              {course.name}
              {course.status === "archived" ? t("（已封存）", " (archived)") : ""}
            </label>
          ))}
        </div>
        {error && <p style={{ color: "var(--color-error-text)" }}>{error}</p>}
        <div className="toolbar dialog-actions">
          <button
            className="btn secondary"
            type="button"
            disabled={isPending}
            onClick={() => setEditingUser(null)}
          >
            {t("取消", "Cancel")}
          </button>
          <button className="btn" type="button" disabled={isPending} onClick={savePermissions}>
            {t("儲存權限", "Save permissions")}
          </button>
        </div>
      </Dialog>
    </section>
  )
}
