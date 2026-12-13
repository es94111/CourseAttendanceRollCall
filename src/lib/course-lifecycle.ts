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
 * 鎖定選課列再讀存在與否（E Low-2）：交易內重查若只用 findUnique，退選交易
 * 仍可在重查與寫入之間提交，讀到的「在選課」在寫入時已過期。FOR SHARE
 * 讓退選的 deleteMany 在此交易結束前阻塞（DELETE 取 FOR NO KEY UPDATE
 * 鎖，與 FOR SHARE 互斥），兩筆交易按取得鎖的先後序列化；不同學生的
 * 選課是不同列，彼此不阻塞。回傳 false 表示交易當下已不在選課。
 * 鎖順序與點名交易一致（課程 → 場次 → 選課），退選交易不取課程列鎖，
 * 只取操作者列鎖與選課列的刪除鎖，不形成反向取鎖環。
 */
export async function lockEnrollment(
  tx: Prisma.TransactionClient,
  studentId: string,
  courseId: string
): Promise<boolean> {
  const [row] = await tx.$queryRaw<{ studentId: string }[]>`
    SELECT "studentId" FROM "course_enrollments"
    WHERE "studentId" = ${studentId} AND "courseId" = ${courseId} FOR SHARE
  `
  return row !== undefined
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
