import { type CourseStatus, Prisma } from "@prisma/client"

// 學生點名可共用課程鎖。封存、開啟與重新開啟時段則要先獨占同一筆課程。
export async function lockCourse(
  tx: Prisma.TransactionClient,
  courseId: string,
  mode: "check-in" | "manage"
) {
  const lock = mode === "check-in" ? Prisma.sql`FOR SHARE` : Prisma.sql`FOR NO KEY UPDATE`
  const [course] = await tx.$queryRaw<
    {
      id: string
      name: string
      dayOfWeek: number
      startTime: string
      endTime: string
      lateThresholdMinutes: number
      status: CourseStatus
    }[]
  >`
    SELECT "id", "name", "dayOfWeek", "startTime", "endTime", "lateThresholdMinutes",
      "status"::text AS "status" FROM "courses" WHERE "id" = ${courseId} ${lock}
  `
  return course
}

/**
 * 鎖定場次列再讀狀態（E L-1）：交易內重查若只用 findUnique，作廢交易
 * 仍可在重查與寫入之間提交，讀到的「active」在寫入時已過期。FOR UPDATE
 * 讓作廢的 update 在此交易結束前阻塞，兩筆交易按取得鎖的先後序列化：
 * 先取得鎖者先寫入，後者重查時看到已作廢的狀態。回傳 undefined 表示
 * 場次不存在，呼叫端一律視為 404。
 */
export async function lockAttendanceSession(
  tx: Prisma.TransactionClient,
  sessionId: string
): Promise<{ status: string } | undefined> {
  const [session] = await tx.$queryRaw<{ status: string }[]>`
    SELECT "status"::text AS "status" FROM "attendance_sessions"
    WHERE "id" = ${sessionId} FOR UPDATE
  `
  return session
}
