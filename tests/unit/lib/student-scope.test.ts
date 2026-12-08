import { describe, expect, it, vi } from "vitest"
import { isStudentWithinCourseScope, loadStudentCourseFootprint } from "@/lib/student-scope"

// 受課程存取限制的工作人員對學生的異動範圍：學生是跨課程共用的資料，
// 修改與刪除不可波及操作者無權存取的課程。

describe("isStudentWithinCourseScope", () => {
  it("lets unrestricted staff change any student", () => {
    expect(
      isStudentWithinCourseScope(null, {
        enrolledCourseIds: ["course-9"],
        recordCourseIds: ["course-9"]
      })
    ).toBe(true)
  })

  it("allows a student whose enrollments and records are all inside the list", () => {
    expect(
      isStudentWithinCourseScope(["course-1", "course-2"], {
        enrolledCourseIds: ["course-1"],
        recordCourseIds: ["course-1", "course-2"]
      })
    ).toBe(true)
  })

  it("rejects a student enrolled only in courses outside the list", () => {
    expect(
      isStudentWithinCourseScope(["course-1"], {
        enrolledCourseIds: ["course-9"],
        recordCourseIds: []
      })
    ).toBe(false)
  })

  it("rejects a student who is enrolled in an accessible course and another one", () => {
    // 受限使用者可以把任何既有學生加入自己的課程；若「有一門課在清單內」就放行，
    // 先加選再編輯即可改寫其他課程學生的身分資料。
    expect(
      isStudentWithinCourseScope(["course-1"], {
        enrolledCourseIds: ["course-1", "course-9"],
        recordCourseIds: []
      })
    ).toBe(false)
  })

  it("rejects a student who only has history left in another course", () => {
    expect(
      isStudentWithinCourseScope(["course-1"], {
        enrolledCourseIds: ["course-1"],
        recordCourseIds: ["course-9"]
      })
    ).toBe(false)
    expect(
      isStudentWithinCourseScope(["course-1"], {
        enrolledCourseIds: [],
        recordCourseIds: ["course-9"]
      })
    ).toBe(false)
  })

  it("allows a freshly created student with no enrollment and no history", () => {
    expect(
      isStudentWithinCourseScope(["course-1"], { enrolledCourseIds: [], recordCourseIds: [] })
    ).toBe(true)
  })

  it("rejects any student with a footprint when the user can access no course at all", () => {
    expect(
      isStudentWithinCourseScope([], { enrolledCourseIds: ["course-1"], recordCourseIds: [] })
    ).toBe(false)
  })
})

describe("loadStudentCourseFootprint", () => {
  it("collects enrolled courses and courses with attendance or leave history", async () => {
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
    // 請假紀錄與出席紀錄都掛在場次底下，刪除學生時會一併移除，兩者都要查。
    expect(db.attendanceSession.findMany).toHaveBeenCalledWith({
      where: {
        OR: [
          { records: { some: { studentId: "student-1" } } },
          { leaveRecords: { some: { studentId: "student-1" } } }
        ]
      },
      select: { courseId: true },
      distinct: ["courseId"]
    })
  })
})
