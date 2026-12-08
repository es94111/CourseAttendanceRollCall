import type { Prisma } from "@prisma/client"

// 受課程存取限制的工作人員對「學生」的異動範圍。
//
// 學生是跨課程共用的全域資料（同一位學生可同時選修多門課），名冊本身對所有
// 工作人員可見，才能把既有學生加入自己的課程。但「修改」與「刪除」會影響該
// 學生在其他課程的身分綁定與出席紀錄，因此受限使用者只能異動落在自己可存取
// 課程範圍內的學生；admin 與未受限使用者（restrictedCourseIds 為 null）不受影響。

export const STUDENT_DELETE_OUT_OF_SCOPE_MESSAGE =
  "此學生在你無權存取的課程仍有選課或出席紀錄，請由管理員處理"

type ScopeDb = Pick<Prisma.TransactionClient, "courseEnrollment" | "attendanceSession">

export interface StudentCourseFootprint {
  /** 學生目前選修的課程 */
  enrolledCourseIds: string[]
  /** 學生留有出席／請假紀錄的課程（含已退選的課程） */
  recordCourseIds: string[]
}

export async function loadStudentCourseFootprint(
  db: ScopeDb,
  studentId: string
): Promise<StudentCourseFootprint> {
  // 依序查詢：交易用戶端同一時間只能執行一個查詢。
  const enrollments = await db.courseEnrollment.findMany({
    where: { studentId },
    select: { courseId: true }
  })
  const sessions = await db.attendanceSession.findMany({
    where: { records: { some: { studentId } } },
    select: { courseId: true },
    distinct: ["courseId"]
  })
  return {
    enrolledCourseIds: enrollments.map((row) => row.courseId),
    recordCourseIds: sessions.map((row) => row.courseId)
  }
}

/**
 * 是否可編輯學生資料（姓名、學號、Google Email 綁定）。
 * - 學生選修了至少一門操作者可存取的課程：可編輯（共同授課的學生仍屬於自己的名單）。
 * - 學生沒有任何選課：僅在沒有清單外課程的出席紀錄時可編輯（例如剛建立、尚未加入課程）。
 */
export function canEditStudentInScope(
  restrictedCourseIds: string[] | null,
  footprint: StudentCourseFootprint
): boolean {
  if (restrictedCourseIds === null) return true
  const allowed = new Set(restrictedCourseIds)
  if (footprint.enrolledCourseIds.length > 0) {
    return footprint.enrolledCourseIds.some((courseId) => allowed.has(courseId))
  }
  return footprint.recordCourseIds.every((courseId) => allowed.has(courseId))
}

/**
 * 是否可刪除學生或其個資。刪除會連同該學生在所有課程的出席紀錄一併移除／去識別化，
 * 因此只要學生在清單外的課程仍有選課或紀錄，就不得由受限使用者刪除。
 */
export function canDeleteStudentInScope(
  restrictedCourseIds: string[] | null,
  footprint: StudentCourseFootprint
): boolean {
  if (restrictedCourseIds === null) return true
  const allowed = new Set(restrictedCourseIds)
  return [...footprint.enrolledCourseIds, ...footprint.recordCourseIds].every((courseId) =>
    allowed.has(courseId)
  )
}
