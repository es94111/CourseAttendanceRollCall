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
