import type { Prisma } from "@prisma/client"

// 受課程存取限制的工作人員對「學生」的異動範圍。
//
// 學生是跨課程共用的全域資料（同一位學生可同時選修多門課）。
//
// 可見範圍：受限使用者的名冊只列出「至少選修一門其可存取課程」的學生。要把其他
// 課程的既有學生加進自己的課程時，改用該課程的跨課程搜尋（只回傳姓名與學號）。
//
// 異動範圍：「修改」與「刪除」會影響學生在其他課程的身分綁定與出席紀錄，因此受限
// 使用者只能異動「所有選課與紀錄都落在自己可存取課程內」的學生；admin 與未受限
// 使用者（restrictedCourseIds 為 null）不受影響。
//
// 編輯與刪除採用同一條規則。編輯不能放寬成「只要有一門課在自己清單內」：受限
// 使用者可以把任何既有學生加入自己的課程，放寬後只要先加選再編輯，就能改寫其他
// 課程學生的姓名、學號與 Google 綁定。跨課程的學生一律交由管理員異動。

export const STUDENT_EDIT_OUT_OF_SCOPE_MESSAGE =
  "此學生在你無權存取的課程仍有選課或出席紀錄，請由管理員修改"

export const STUDENT_DELETE_OUT_OF_SCOPE_MESSAGE =
  "此學生在你無權存取的課程仍有選課或出席紀錄，請由管理員處理"

type ScopeDb = Pick<Prisma.TransactionClient, "courseEnrollment" | "attendanceSession">
type StudentDb = Pick<Prisma.TransactionClient, "student">

/**
 * 名冊可見範圍的查詢條件：未受限（null）不加條件；受限時只列出至少選修一門可存取
 * 課程的學生。尚未加入任何課程的學生對受限使用者不可見。
 */
export function visibleStudentWhere(
  restrictedCourseIds: string[] | null
): Prisma.StudentWhereInput {
  if (restrictedCourseIds === null) return {}
  return { enrollments: { some: { courseId: { in: restrictedCourseIds } } } }
}

/**
 * isStudentWithinCourseScope 的批次版本：在 within 指定的學生之中，找出「在可存取
 * 課程之外仍有選課或出席／請假紀錄」的學生 ID。名冊頁用它決定編輯／刪除按鈕是否
 * 可用；實際的權限判斷仍由 API 在交易內執行。
 */
export async function findStudentIdsOutsideCourseScope(
  db: StudentDb,
  restrictedCourseIds: string[] | null,
  within: Prisma.StudentWhereInput
): Promise<Set<string>> {
  if (restrictedCourseIds === null) return new Set()
  const outside = { courseId: { notIn: restrictedCourseIds } }
  const rows = await db.student.findMany({
    where: {
      AND: [
        within,
        {
          OR: [
            { enrollments: { some: outside } },
            { records: { some: { session: outside } } },
            { leaveRecords: { some: { session: outside } } }
          ]
        }
      ]
    },
    select: { id: true }
  })
  return new Set(rows.map((row) => row.id))
}

/** 讓使用者輸入的 %、_ 與 \ 在 LIKE／ILIKE 查詢中只代表字元本身。 */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`)
}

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
  // 請假紀錄與出席紀錄一樣掛在場次底下，刪除學生時也會一併移除，兩者都要算進來。
  const sessions = await db.attendanceSession.findMany({
    where: {
      OR: [{ records: { some: { studentId } } }, { leaveRecords: { some: { studentId } } }]
    },
    select: { courseId: true },
    distinct: ["courseId"]
  })
  return {
    enrolledCourseIds: enrollments.map((row) => row.courseId),
    recordCourseIds: sessions.map((row) => row.courseId)
  }
}

/**
 * 學生是否完全落在操作者可存取的課程範圍內，可由其編輯（姓名、學號、Google Email
 * 綁定）、刪除或刪除個資。
 *
 * 只要學生在清單外的課程仍有選課或出席／請假紀錄就不在範圍內：這些異動會影響該
 * 課程的點名身分與紀錄。尚未加入任何課程、也沒有任何紀錄的學生（例如剛建立）
 * 視為在範圍內。
 */
export function isStudentWithinCourseScope(
  restrictedCourseIds: string[] | null,
  footprint: StudentCourseFootprint
): boolean {
  if (restrictedCourseIds === null) return true
  const allowed = new Set(restrictedCourseIds)
  return [...footprint.enrolledCourseIds, ...footprint.recordCourseIds].every((courseId) =>
    allowed.has(courseId)
  )
}
