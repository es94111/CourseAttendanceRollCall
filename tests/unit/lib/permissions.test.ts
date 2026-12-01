import { describe, expect, it, vi } from "vitest"

// 細粒度權限解析的迴歸測試：
// 1. admin 全開、student 全關、user 以預設值為底套用覆寫（破壞性刪除預設關閉）。
// 2. 課程存取：無清單＝不限、有清單＝僅清單內。
// 3. 資料庫中的非法權限鍵會被 sanitize 丟棄，不影響其他鍵。

vi.mock("@/lib/prisma", () => ({ prisma: {} }))

import {
  canAccessCourse,
  isPermissionKey,
  PERMISSION_KEYS,
  resolveEffectivePermissions,
  sanitizePermissionOverrides,
  USER_DEFAULT_PERMISSIONS
} from "@/lib/permissions"

describe("resolveEffectivePermissions", () => {
  it("grants admins every permission regardless of overrides", () => {
    const resolved = resolveEffectivePermissions("admin", { course_create: false })
    for (const key of PERMISSION_KEYS) expect(resolved[key]).toBe(true)
  })

  it("denies students every permission regardless of overrides", () => {
    const resolved = resolveEffectivePermissions("student", { course_create: true })
    for (const key of PERMISSION_KEYS) expect(resolved[key]).toBe(false)
  })

  it("uses role defaults for users without overrides", () => {
    const resolved = resolveEffectivePermissions("user")
    expect(resolved).toEqual(USER_DEFAULT_PERMISSIONS)
    // 破壞性刪除預設關閉、日常操作預設開放。
    expect(resolved.course_delete).toBe(false)
    expect(resolved.student_delete).toBe(false)
    expect(resolved.session_delete).toBe(false)
    expect(resolved.course_create).toBe(true)
    expect(resolved.session_open).toBe(true)
    expect(resolved.attendance_override).toBe(true)
  })

  it("applies per-key overrides on top of user defaults", () => {
    const resolved = resolveEffectivePermissions("user", {
      course_create: false,
      course_delete: true
    })
    expect(resolved.course_create).toBe(false)
    expect(resolved.course_delete).toBe(true)
    expect(resolved.student_create).toBe(true)
  })

  it("treats unknown roles as fully denied", () => {
    const resolved = resolveEffectivePermissions("superadmin")
    for (const key of PERMISSION_KEYS) expect(resolved[key]).toBe(false)
    expect(resolveEffectivePermissions(null).course_create).toBe(false)
    expect(resolveEffectivePermissions(undefined).course_create).toBe(false)
  })
})

describe("sanitizePermissionOverrides / isPermissionKey", () => {
  it("keeps only known permission keys from stored rows", () => {
    const overrides = sanitizePermissionOverrides([
      { key: "course_create", allowed: false },
      { key: "role", allowed: true },
      { key: "isAdmin", allowed: true },
      { key: "session_close", allowed: true }
    ])
    expect(overrides).toEqual({ course_create: false, session_close: true })
  })

  it("recognizes exactly the declared keys", () => {
    for (const key of PERMISSION_KEYS) expect(isPermissionKey(key)).toBe(true)
    expect(isPermissionKey("admin")).toBe(false)
    expect(isPermissionKey("")).toBe(false)
  })
})

describe("canAccessCourse", () => {
  it("allows every course when unrestricted (null)", () => {
    expect(canAccessCourse(null, "course-1")).toBe(true)
    expect(canAccessCourse(null, "anything")).toBe(true)
  })

  it("allows only listed courses when restricted", () => {
    expect(canAccessCourse(["course-1", "course-2"], "course-2")).toBe(true)
    expect(canAccessCourse(["course-1"], "course-2")).toBe(false)
    expect(canAccessCourse([], "course-1")).toBe(false)
  })
})
