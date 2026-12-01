// 細粒度權限的純定義與解析（不依賴資料庫）：權限鍵、角色預設、覆寫合成與
// 課程存取判斷。DB 載入在 permissions.ts；驗證 schema 等純模組只依賴本檔。

import type { UserRole } from "@/types"

// 細粒度權限的單一事實來源。
//
// 角色模型：
// - admin（管理員）：全權，包含使用者與權限管理、系統設定、日誌檢視等專屬功能，
//   不受個別權限覆寫與課程存取限制影響。
// - user（一般使用者）：後台工作人員。實際權限 = 角色預設值（USER_DEFAULT_PERMISSIONS）
//   被管理員的個別覆寫（user_permissions 表）逐鍵取代後的結果；另可被管理員以
//   course_access 清單限制可存取的課程（有任一筆紀錄＝受限，無紀錄＝不限）。
// - student（學生）：無任何後台權限，僅能點名與查看自己的出缺席紀錄。
//
// 所有授權判斷都必須在伺服器端依此模組執行，前端隱藏按鈕只是 UX，伺服器為準。

export const PERMISSION_KEYS = [
  "course_create",
  "course_update",
  "course_delete",
  "student_create",
  "student_update",
  "student_delete",
  "session_open",
  "session_update",
  "session_close",
  "session_delete",
  "attendance_override",
  "attendance_export"
] as const

export type PermissionKey = (typeof PERMISSION_KEYS)[number]

export type PermissionMap = Record<PermissionKey, boolean>
export type PermissionOverrides = Partial<Record<PermissionKey, boolean>>

export const PERMISSION_LABELS: Record<PermissionKey, { zh: string; en: string }> = {
  course_create: { zh: "建立課程", en: "Create courses" },
  course_update: { zh: "編輯課程", en: "Edit courses" },
  course_delete: { zh: "封存／刪除課程", en: "Archive / delete courses" },
  student_create: {
    zh: "建立學生（含匯入、加入名單）",
    en: "Create students (incl. import, roster add)"
  },
  student_update: { zh: "編輯學生（含移除名單）", en: "Edit students (incl. roster removal)" },
  student_delete: { zh: "刪除學生／刪除個資", en: "Delete students / personal data" },
  session_open: { zh: "開啟／重新開啟點名", en: "Open / reopen roll calls" },
  session_update: { zh: "編輯點名設定", en: "Edit roll-call settings" },
  session_close: { zh: "關閉點名", en: "Close roll calls" },
  session_delete: { zh: "作廢點名", en: "Void roll calls" },
  attendance_override: { zh: "補登／修正出席與請假", en: "Manual attendance changes and leave" },
  attendance_export: { zh: "匯出出席資料", en: "Export attendance data" }
}

// 一般使用者的角色預設值：日常操作預設開放，破壞性刪除預設關閉（最小權限）。
export const USER_DEFAULT_PERMISSIONS: PermissionMap = {
  course_create: true,
  course_update: true,
  course_delete: false,
  student_create: true,
  student_update: true,
  student_delete: false,
  session_open: true,
  session_update: true,
  session_close: true,
  session_delete: false,
  attendance_override: true,
  attendance_export: true
}

export function isStaffRole(role: UserRole | string | null | undefined): boolean {
  return role === "admin" || role === "user"
}

export function isPermissionKey(value: string): value is PermissionKey {
  return (PERMISSION_KEYS as readonly string[]).includes(value)
}

/** 只保留合法權限鍵的覆寫（資料庫內容視為不可信輸入，讀取時一律再驗證）。 */
export function sanitizePermissionOverrides(
  rows: Array<{ key: string; allowed: boolean }>
): PermissionOverrides {
  const overrides: PermissionOverrides = {}
  for (const row of rows) {
    if (isPermissionKey(row.key)) overrides[row.key] = row.allowed
  }
  return overrides
}

/**
 * 計算有效權限：admin 全開、student 全關、user 以預設值為底套用覆寫。
 * 純函式，供 API guard、SSR 頁面與測試共用。
 */
export function resolveEffectivePermissions(
  role: UserRole | string | null | undefined,
  overrides: PermissionOverrides = {}
): PermissionMap {
  if (role === "admin") {
    return Object.fromEntries(PERMISSION_KEYS.map((key) => [key, true])) as PermissionMap
  }
  if (role !== "user") {
    return Object.fromEntries(PERMISSION_KEYS.map((key) => [key, false])) as PermissionMap
  }
  const resolved = { ...USER_DEFAULT_PERMISSIONS }
  for (const key of PERMISSION_KEYS) {
    if (overrides[key] !== undefined) resolved[key] = overrides[key]
  }
  return resolved
}

/**
 * 課程存取判斷：restrictedCourseIds 為 null 代表未受限制（admin 或無任何清單紀錄），
 * 否則僅清單內課程可存取。
 */
export function canAccessCourse(restrictedCourseIds: string[] | null, courseId: string): boolean {
  return restrictedCourseIds === null || restrictedCourseIds.includes(courseId)
}
