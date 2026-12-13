import { courseAccessError, error, handleRouteError, requirePermission } from "@/lib/api"
import { writeAuditLog } from "@/lib/audit"
import { attendanceMatrixToCsv } from "@/lib/csv"
import { prisma } from "@/lib/prisma"
import { endOfTaipeiDay, startOfTaipeiDay } from "@/lib/time"

export async function GET(request: Request, props: any) {
  const params = await props.params
  const guard = await requirePermission("attendance_export", "GET")
  if ("response" in guard) return guard.response
  // 檔名拼接 params.id：先驗證 id 格式（與 checkin 的 SESSION_ID_PATTERN 同規則），
  // 畸形 id 視為課程不存在，不把未驗證字串放進 Content-Disposition。
  if (typeof params.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(params.id)) {
    return error("課程不存在", 404, { code: "NOT_FOUND" })
  }
  const accessError = courseAccessError(guard.user, params.id)
  if (accessError) return accessError
  try {
    const url = new URL(request.url)
    const startDate = url.searchParams.get("startDate")
    const endDate = url.searchParams.get("endDate")
    if (url.searchParams.get("confirmed") !== "true") return error("需確認 PII 匯出警告", 400)
    const dateWhere =
      startDate || endDate
        ? {
            createdAt: {
              gte: startDate ? startOfTaipeiDay(startDate) : undefined,
              lte: endDate ? endOfTaipeiDay(endDate) : undefined
            }
          }
        : {}
    const [sessions, enrollments] = await Promise.all([
      prisma.attendanceSession.findMany({
        where: { courseId: params.id, ...dateWhere },
        include: { records: { include: { student: true } } },
        orderBy: { createdAt: "asc" }
      }),
      prisma.courseEnrollment.findMany({
        where: { courseId: params.id },
        include: { student: true },
        orderBy: { createdAt: "asc" }
      })
    ])

    const enrolledStudents = enrollments.map(({ student }) => student)
    const enrolledStudentIds = new Set(enrolledStudents.map((student) => student.id))
    // 矩陣格式（v0.14.1）：直列是學生、橫列是日期。學生清單先放選課順序，
    // 再補已退選但有歷史紀錄的學生（按紀錄首次出現順序），缺席格子由
    // attendanceMatrixToCsv 以無紀錄即 absent 補齊。
    const students = [...enrolledStudents]
    const recordsByStudentSession = new Map<
      string,
      { status: string | null; attendedAt: Date | null }
    >()
    for (const session of sessions) {
      for (const record of session.records) {
        recordsByStudentSession.set(`${record.studentId}:${session.id}`, {
          status: record.status,
          attendedAt: record.attendedAt
        })
        if (!enrolledStudentIds.has(record.studentId)) {
          enrolledStudentIds.add(record.studentId)
          students.push(record.student)
        }
      }
    }

    // 上限改以格子總數（學生數 × 場次數）計：矩陣改列為學生後列數會變少，
    // 原本的列數上限語意不再適用；超過 30,000 格同樣回 400 請縮小日期範圍。
    const total = students.length * sessions.length
    if (total > 30_000) return error("匯出格數超過 30,000，請縮小日期範圍", 400)
    await writeAuditLog({
      eventType: "export_attendance",
      actorId: guard.user.id,
      actorEmail: guard.user.email ?? "",
      target: {
        courseId: params.id,
        startDate: startDate ?? "全部時間",
        endDate: endDate ?? "全部時間",
        total
      }
    })
    return new Response(attendanceMatrixToCsv(students, sessions, recordsByStudentSession), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Disposition": `attachment; filename="attendance-${params.id}.csv"; filename*=UTF-8''attendance-${params.id}.csv`
      }
    })
  } catch (cause) {
    return handleRouteError(cause)
  }
}
