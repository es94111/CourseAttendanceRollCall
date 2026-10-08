import { error, handleRouteError, json } from "@/lib/api"
import { auth } from "@/lib/auth"
import { checkConnectionAccess } from "@/lib/connection-access"
import { normalizeEmail } from "@/lib/email"
import { prisma } from "@/lib/prisma"
import { hasTrustedRequestOrigin } from "@/lib/request-security"
import { expireSessionIfNeeded } from "@/lib/session-expiry"
import { isCheckedInAttendanceStatus } from "@/lib/status-label"
import { toTaipeiIso } from "@/lib/time"

export async function GET(_request: Request, props: any) {
  const params = await props.params
  const requestMeta = {
    path: `/api/checkin/sessions/${params.id}`,
    method: "GET",
    sessionId: params.id
  }
  if (!hasTrustedRequestOrigin(_request.headers)) {
    return error("請求來源驗證失敗", 403, { ...requestMeta, code: "ORIGIN_UNTRUSTED" })
  }
  const access = await checkConnectionAccess(_request.headers, `/api/checkin/sessions/${params.id}`)
  if (!access.allowed)
    // access.reason 可能包含環境變數名稱或命中的封鎖規則內容，僅記錄於 detail
    // 供管理後台查看，回給學生的訊息固定為通用措辭。
    return error("此連線來源已被封鎖，請聯絡課程管理員", 403, {
      ...requestMeta,
      code: "CONNECTION_BLOCKED",
      ipAddress: access.identity.ipAddress,
      ipCountry: access.identity.ipCountry,
      userAgent: access.identity.userAgent,
      detail: { internalReason: access.reason }
    })
  try {
    await expireSessionIfNeeded(params.id)
    const session = await prisma.attendanceSession.findUnique({
      where: { id: params.id },
      include: { course: true }
    })
    if (!session)
      return error("點名 Session 不存在", 404, { ...requestMeta, code: "SESSION_NOT_FOUND" })

    const userSession = await auth()
    const userEmail = normalizeEmail(userSession?.user?.email)
    let student = userEmail
      ? await prisma.student.findFirst({
          where: { googleEmail: { equals: userEmail, mode: "insensitive" } }
        })
      : null
    if (!student && userSession?.user?.id) {
      student = await prisma.student.findFirst({ where: { userId: userSession.user.id } })
    }
    const record = student
      ? await prisma.attendanceRecord.findUnique({
          where: { sessionId_studentId: { sessionId: session.id, studentId: student.id } }
        })
      : null

    return json({
      sessionId: session.id,
      courseName: session.course.name,
      sessionStatus: session.status,
      officialStartTime: toTaipeiIso(session.officialStartTime),
      attendance: record
        ? {
            status: record.status,
            attendedAt: isCheckedInAttendanceStatus(record.status)
              ? toTaipeiIso(record.attendedAt)
              : null
          }
        : null
    })
  } catch (cause) {
    return handleRouteError(cause, requestMeta)
  }
}
