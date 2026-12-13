import { error, handleRouteError, json } from "@/lib/api"
import { auth } from "@/lib/auth"
import { checkConnectionAccess } from "@/lib/connection-access"
import { normalizeEmail } from "@/lib/email"
import { prisma } from "@/lib/prisma"
import { createRateLimiter } from "@/lib/rate-limit"
import { getClientIpMetadata, sourceNetworkKey } from "@/lib/request-ip"
import { hasTrustedRequestOrigin } from "@/lib/request-security"
import { expireSessionIfNeeded } from "@/lib/session-expiry"
import { isCheckedInAttendanceStatus } from "@/lib/status-label"
import { toTaipeiIso } from "@/lib/time"

// 未登入端點速率限制（M9）：每來源網路每分鐘 120 次。點名頁載入與
// 輪詢會呼叫此端點，正常流量遠低於上限；未登入即可觸發，不可無上限。
// key 刻意只用來源網路、不含 sessionId：sessionId 由用戶端任意指定，
// 若併入 key，單一來源送大量假 sessionId 就能塞滿限流表（10k 上限），
// 之後合法的新來源一律 429（E-B1 武器化）。來源網路的 key 空間有界，
// 假 sessionId 再多也只耗用同一個來源的額度，不會波及他人。
const checkinSessionLimiter = createRateLimiter()

// 僅供測試重置狀態，正式流程不應呼叫。
export function resetCheckinSessionRateLimitForTests() {
  checkinSessionLimiter.reset()
}

// L9 設計取捨（已評估，刻意保留）：此端點未登入即可呼叫，回傳 courseName、
// sessionStatus 與 officialStartTime。點名頁在登入前就必須顯示課程名稱、
// 場次狀態與官方開始時間（判斷遲到基準），收緊會讓未登入的點名頁無法渲染。
// 除此三者外不回傳其他欄位：不回傳課程 ID 以外的識別資訊、不回傳學生名單、
// 不回傳 QR token；自己的出席紀錄只在已登入且身分對應時才回傳。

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
  const rateKey = sourceNetworkKey(access.identity.ipAddress ?? "")
  const rate = checkinSessionLimiter.check(rateKey, { limit: 120, windowMs: 60 * 1000 })
  if (!rate.allowed) {
    const response = error("請求過於頻繁，請稍候再試", 429, {
      ...requestMeta,
      code: "RATE_LIMITED"
    })
    response.headers.set("Retry-After", String(rate.retryAfterSeconds))
    return response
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
