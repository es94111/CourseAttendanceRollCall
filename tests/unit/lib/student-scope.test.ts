import { describe, expect, it, vi } from "vitest"
import {
  canDeleteStudentInScope,
  canEditStudentInScope,
  loadStudentCourseFootprint
} from "@/lib/student-scope"

// 受課程存取限制的工作人員對學生的異動範圍：學生是跨課程共用的資料，
// 修改與刪除不可波及操作者無權存取的課程。

describe("canEditStudentInScope", () => {
  it("lets unrestricted staff edit any student", () => {
    expect(
      canEditStudentInScope(null, {
        enrolledCourseIds: ["course-9"],
        recordCourseIds: ["course-9"]
      })
    ).toBe(true)
  })

  it("allows a student enrolled in at least one accessible course", () => {
    expect(
      canEditStudentInScope(["course-1"], {
        enrolledCourseIds: ["course-1", "course-9"],
        recordCourseIds: ["course-9"]
      })
    ).toBe(true)
  })

  it("rejects a student enrolled only in courses outside the list", () => {
    expect(
      canEditStudentInScope(["course-1"], { enrolledCourseIds: ["course-9"], recordCourseIds: [] })
    ).toBe(false)
  })

  it("allows a freshly created student with no enrollment and no history", () => {
    expect(
      canEditStudentInScope(["course-1"], { enrolledCourseIds: [], recordCourseIds: [] })
    ).toBe(true)
  })

  it("rejects an unenrolled student who still has history in another course", () => {
    expect(
      canEditStudentInScope(["course-1"], { enrolledCourseIds: [], recordCourseIds: ["course-9"] })
    ).toBe(false)
  })

  it("rejects everything with history elsewhere when the user can access no course at all", () => {
    expect(
      canEditStudentInScope([], { enrolledCourseIds: ["course-1"], recordCourseIds: [] })
    ).toBe(false)
  })
})

describe("canDeleteStudentInScope", () => {
  it("lets unrestricted staff delete any student", () => {
    expect(
      canDeleteStudentInScope(null, { enrolledCourseIds: ["course-9"], recordCourseIds: [] })
    ).toBe(true)
  })

  it("allows deletion when every enrollment and record is inside the list", () => {
    expect(
      canDeleteStudentInScope(["course-1", "course-2"], {
        enrolledCourseIds: ["course-1"],
        recordCourseIds: ["course-1", "course-2"]
      })
    ).toBe(true)
  })

  it("rejects deletion when the student is also enrolled in another course", () => {
    // 編輯允許（共同授課的學生），但刪除會連同另一門課的紀錄一起刪掉，必須拒絕。
    const footprint = { enrolledCourseIds: ["course-1", "course-9"], recordCourseIds: [] }
    expect(canEditStudentInScope(["course-1"], footprint)).toBe(true)
    expect(canDeleteStudentInScope(["course-1"], footprint)).toBe(false)
  })

  it("rejects deletion when only attendance history remains in another course", () => {
    expect(
      canDeleteStudentInScope(["course-1"], {
        enrolledCourseIds: ["course-1"],
        recordCourseIds: ["course-9"]
      })
    ).toBe(false)
  })
})

describe("loadStudentCourseFootprint", () => {
  it("collects enrolled courses and courses with attendance history", async () => {
    const db = {
      courseEnrollment: {
        findMany: vi.fn(async () => [{ courseId: "course-1" }, { courseId: "course-2" }])
      },
      attendanceSession: { findMany: vi.fn(async () => [{ courseId: "course-3" }]) }
    }

    await expect(loadStudentCourseFootprint(db as never, "student-1")).resolves.toEqual({
      enrolledCourseIds: ["course-1", "course-2"],
      recordCourseIds: ["course-3"]
    })
    expect(db.courseEnrollment.findMany).toHaveBeenCalledWith({
      where: { studentId: "student-1" },
      select: { courseId: true }
    })
    expect(db.attendanceSession.findMany).toHaveBeenCalledWith({
      where: { records: { some: { studentId: "student-1" } } },
      select: { courseId: true },
      distinct: ["courseId"]
    })
  })
})
