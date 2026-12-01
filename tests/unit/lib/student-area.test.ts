import { beforeEach, describe, expect, it, vi } from "vitest"

const studentDb = vi.hoisted(() => ({
  findFirst: vi.fn()
}))
vi.mock("@/lib/prisma", () => ({ prisma: { student: studentDb } }))

import { canEnterStudentArea, resolveBoundStudentId } from "@/lib/student-area"

beforeEach(() => {
  studentDb.findFirst.mockReset()
})

describe("resolveBoundStudentId", () => {
  it("resolves the binding by googleEmail first (case-insensitive)", async () => {
    studentDb.findFirst.mockResolvedValue({ id: "student-by-email" })

    await expect(
      resolveBoundStudentId({ userId: "user-1", email: "  Student@Example.COM " })
    ).resolves.toBe("student-by-email")
    // Email 正規化後以 insensitive 模式比對，且命中後不再查 userId。
    expect(studentDb.findFirst).toHaveBeenCalledTimes(1)
    expect(studentDb.findFirst).toHaveBeenCalledWith({
      where: { googleEmail: { equals: "student@example.com", mode: "insensitive" } },
      select: { id: true }
    })
  })

  it("falls back to the userId binding when no student matches the email", async () => {
    studentDb.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "student-by-id" })

    await expect(
      resolveBoundStudentId({ userId: "user-1", email: "student@example.com" })
    ).resolves.toBe("student-by-id")
    expect(studentDb.findFirst).toHaveBeenCalledTimes(2)
    expect(studentDb.findFirst).toHaveBeenLastCalledWith({
      where: { userId: "user-1" },
      select: { id: true }
    })
  })

  it("resolves by userId when the account has no email", async () => {
    studentDb.findFirst.mockResolvedValue({ id: "student-by-id" })

    await expect(resolveBoundStudentId({ userId: "user-1", email: null })).resolves.toBe(
      "student-by-id"
    )
    expect(studentDb.findFirst).toHaveBeenCalledTimes(1)
    expect(studentDb.findFirst).toHaveBeenCalledWith({
      where: { userId: "user-1" },
      select: { id: true }
    })
  })

  it("returns null when neither binding matches", async () => {
    studentDb.findFirst.mockResolvedValue(null)

    await expect(
      resolveBoundStudentId({ userId: "user-1", email: "nobody@example.com" })
    ).resolves.toBeNull()
  })

  it("returns null without querying when there is no identity at all", async () => {
    await expect(resolveBoundStudentId({ userId: null, email: null })).resolves.toBeNull()
    await expect(resolveBoundStudentId({})).resolves.toBeNull()
    expect(studentDb.findFirst).not.toHaveBeenCalled()
  })
})

describe("canEnterStudentArea", () => {
  it("denies when there is no session or no user", async () => {
    await expect(canEnterStudentArea(null)).resolves.toBe(false)
    await expect(canEnterStudentArea(undefined)).resolves.toBe(false)
    await expect(canEnterStudentArea({})).resolves.toBe(false)
    await expect(canEnterStudentArea({ user: null })).resolves.toBe(false)
    expect(studentDb.findFirst).not.toHaveBeenCalled()
  })

  it("allows the student role even without a binding (not-bound state is preserved)", async () => {
    studentDb.findFirst.mockResolvedValue(null)

    await expect(
      canEnterStudentArea({ user: { id: "user-1", email: "s@example.com", role: "student" } })
    ).resolves.toBe(true)
    // role 為 student 時直接放行，不需要查綁定。
    expect(studentDb.findFirst).not.toHaveBeenCalled()
  })

  it("allows a user-role account that has a bound student record (by email)", async () => {
    studentDb.findFirst.mockResolvedValue({ id: "student-1" })

    await expect(
      canEnterStudentArea({ user: { id: "user-1", email: "s@example.com", role: "user" } })
    ).resolves.toBe(true)
  })

  it("allows an admin-role account bound to a student record (by userId fallback)", async () => {
    studentDb.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "student-1" })

    await expect(
      canEnterStudentArea({ user: { id: "user-9", email: "a@example.com", role: "admin" } })
    ).resolves.toBe(true)
  })

  it("denies staff accounts without a bound student record", async () => {
    studentDb.findFirst.mockResolvedValue(null)

    await expect(
      canEnterStudentArea({ user: { id: "user-1", email: "t@example.com", role: "user" } })
    ).resolves.toBe(false)
    await expect(
      canEnterStudentArea({ user: { id: "user-2", email: "a@example.com", role: "admin" } })
    ).resolves.toBe(false)
  })
})
