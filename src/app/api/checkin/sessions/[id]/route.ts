import { error, handleRouteError, json } from "@/lib/api"
import { auth } from "@/lib/auth"
import { checkConnectionAccess } from "@/lib/connection-access"
import { normalizeEmail } from "@/lib/email"
import { prisma } from "@/lib/prisma"
import { getClientIpMetadata } from "@/lib/request-ip"
import { hasTrustedRequestOrigin } from "@/lib/request-security"
import { expireSessionIfNeeded } from "@/lib/session-expiry"
import { isCheckedInAttendanceStatus } from "@/lib/status-label"
import { toTaipeiIso } from "@/lib/time"

// 此端點未登入即可呼叫，網址中的 id 由用戶端任意指定。Session ID 是系統產生的
// 英數字串，其餘形式（控制字元、超長字串…）不可能對應到任何場次，直接視為不存在，
// 不拿去查資料庫——否則未登入的人可以用畸形 id 反覆製造伺服器內部錯誤。
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

export async function GET(_request: Request, props: any) {
  const params = await props.params
  const validId = typeof params.id === "string" && SESSION_ID_PATTERN.test(params.id)
  // 畸形 id 不寫進錯誤紀錄的路徑與場次欄位。
  const baseMeta = validId
    ? { path: `/api/checkin/sessions/${params.id}`, method: "GET", sessionId: params.id }
    : { path: "/api/checkin/sessions/[id]", method: "GET" }
  if (!hasTrustedRequestOrigin(_request.headers)) {
    const clientIp = getClientIpMetadata(_request.headers)
    return error("請求來源驗證失敗", 403, {
      ...baseMeta,
      code: "ORIGIN_UNTRUSTED",
      ipAddress: clientIp.ipAddress,
      ipCountry: clientIp.ipCountry
    })
  }
  const access = await checkConnectionAccess(_request.headers, baseMeta.path)
  // 之後的錯誤都附上來源：未登入流量的錯誤紀錄才會受「每個來源」的額度約束，
  // 不會由單一來源用掉所有流程共用的額度。
  const requestMeta = {
    ...baseMeta,
    ipAddress: access.identity.ipAddress,
    ipCountry: access.identity.ipCountry
  }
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
  if (!validId) {
    return error("點名 Session 不存在", 404, { ...requestMeta, code: "SESSION_NOT_FOUND" })
  }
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
