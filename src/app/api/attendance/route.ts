import type { AttendanceSession } from "@prisma/client"
import { ApiRouteError, error, handleRouteError, json, parseJson, requireUser } from "@/lib/api"
import { withAuditTransaction } from "@/lib/audit"
import { evaluateConnectionAccess } from "@/lib/connection-access"
import { lockCourse } from "@/lib/course-lifecycle"
import { normalizeEmail } from "@/lib/email"
import { verifyToken } from "@/lib/hmac"
import { lookupIpinfo } from "@/lib/ipinfo"
import { prisma } from "@/lib/prisma"
import { claimQrToken } from "@/lib/qr-token-use"
import { safelyEnqueueRagicSync } from "@/lib/ragic-sync"
import { checkRateLimit } from "@/lib/rate-limit"
import { getClientIpMetadata } from "@/lib/request-ip"
import {
  attendanceStatus,
  expireSessionIfNeeded,
  isPastSessionDeadline
} from "@/lib/session-expiry"
import { isCheckedInAttendanceStatus } from "@/lib/status-label"
import { getIpShareLimit } from "@/lib/system-settings"
import { toTaipeiIso } from "@/lib/time"
import { attendanceSchema } from "@/lib/validation"

type TokenSettings = Pick<
  AttendanceSession,
  "courseId" | "gracePeriodSeconds" | "qrCodeValiditySeconds"
>
type LockedSession = TokenSettings &
  Pick<AttendanceSession, "status" | "createdAt" | "autoExpireMinutes">

function assertCheckinToken(
  token: string,
  sessionId: string,
  { courseId, gracePeriodSeconds, qrCodeValiditySeconds }: TokenSettings,
  now = Date.now()
) {
  const result = verifyToken(token, gracePeriodSeconds, now, qrCodeValiditySeconds)
  if (!result.valid || result.sessionId !== sessionId) {
    throw new ApiRouteError("點名連結已失效，請重新掃描最新的 QR Code", 400, {
      code: "TOKEN_INVALID",
      courseId,
      detail: { qrCodeValiditySeconds, gracePeriodSeconds }
    })
  }
}

export async function POST(request: Request) {
  const guard = await requireUser("POST")
  if ("response" in guard) return guard.response
  // 解析請求內容前就已知的錯誤情境：格式錯誤與被限流的請求也要歸屬到登入帳號。
  const accountMeta = {
    path: "/api/attendance",
    method: "POST",
    userId: guard.user.id,
    userEmail: guard.user.email
  }
  const userAgent = request.headers.get("user-agent")
  // 來源 IP 中繼資料整份請求只取一次：速率限制與後段的連線檢查／同 IP
  // 分享上限共用同一份結果，避免重複呼叫造成兩處看到不同 IP。
  const clientIp = getClientIpMetadata(request.headers)
  // 點名端點速率限制：同一登入帳號在 5 分鐘內最多提交 60 次。
  // 擋下重複猜測 QR Code token 與自動化重送；正常學生操作（含弱網路
  // 重試）遠低於此上限，不受影響。計數為程序內記憶體（見 rate-limit.ts）。
  // key 刻意只用登入帳號、不含來源 IP：來源 IP 取自轉發標頭，origin 可被
  // 直接連線時能由用戶端任意指定——若併入 key，單一帳號輪替假 IP 就能
  // 繞過上限，並把限流表塞滿（達上限時 fail-closed）讓其他學生無法點名。
  // 限流排在解析請求內容之前：格式錯誤的請求同樣計入次數，不能拿來無限重送。
  // 代價是被限流的錯誤紀錄不含場次（此時尚未讀取請求內容），僅能依帳號查詢。
  const rate = checkRateLimit(`checkin:${guard.user.id}`, {
    limit: 60,
    windowMs: 5 * 60 * 1000
  })
  if (!rate.allowed) {
    const response = error("點名請求過於頻繁，請稍候再試", 429, {
      ...accountMeta,
      code: "RATE_LIMITED",
      ipAddress: clientIp.ipAddress
    })
    response.headers.set("Retry-After", String(rate.retryAfterSeconds))
    return response
  }
  const parsed = await parseJson(request, attendanceSchema, {
    ...accountMeta,
    ipAddress: clientIp.ipAddress
  })
  if ("response" in parsed) return parsed.response
  // 共用的錯誤情境欄位：每個 error() 呼叫都會補上目前已知的資訊，
  // 讓管理後台「錯誤紀錄」頁面能看出是哪個 Session／學生／裝置發生問題。
  const requestMeta = { ...accountMeta, sessionId: parsed.data.sessionId }
  // Hoisted so the P2002 fallback in the catch block can re-read the winning
  // record when a concurrent duplicate submission loses the unique race.
  let student: {
    id: string
    studentCode: string | null
    name: string
    googleEmail: string | null
    userId: string | null
  } | null = null
  try {
    await expireSessionIfNeeded(parsed.data.sessionId)
    const session = await prisma.attendanceSession.findUnique({
      where: { id: parsed.data.sessionId },
      include: { course: true }
    })
    if (!session)
      return error("點名 Session 不存在", 404, { ...requestMeta, code: "SESSION_NOT_FOUND" })
    assertCheckinToken(parsed.data.token, parsed.data.sessionId, session)
    if (session.course.status !== "active" || session.status !== "active")
      return error(
        session.course.status === "archived" ? "課程已封存，無法點名" : "Session 已關閉",
        403,
        {
          ...requestMeta,
          code: "SESSION_CLOSED",
          courseId: session.courseId,
          detail: { sessionStatus: session.status, courseStatus: session.course.status }
        }
      )
    const ipinfo = await lookupIpinfo(clientIp.ipAddress)
    const ipCountry = ipinfo.ipCountry ?? clientIp.ipCountry
    const access = await evaluateConnectionAccess({
      ipAddress: clientIp.ipAddress,
      ipCountry,
      ipCountryName: ipinfo.ipCountryName,
      ipAsn: ipinfo.ipAsn,
      ipAsnName: ipinfo.ipAsnName
    })
    if (!access.allowed)
      // access.reason 可能包含環境變數名稱或命中的封鎖規則內容，僅記錄於 detail
      // 供管理後台查看，回給學生的訊息固定為通用措辭。
      return error("此連線來源不允許點名，請聯絡課程管理員", 403, {
        ...requestMeta,
        code: "CONNECTION_BLOCKED",
        courseId: session.courseId,
        ipAddress: clientIp.ipAddress,
        ipCountry,
        userAgent,
        detail: { internalReason: access.reason }
      })
    const userEmail = normalizeEmail(guard.user.email)
    if (!userEmail)
      return error("Google 帳號缺少 Email，無法點名", 400, {
        ...requestMeta,
        code: "GOOGLE_EMAIL_MISSING",
        courseId: session.courseId,
        ipAddress: clientIp.ipAddress,
        ipCountry
      })
    // 只接受管理員預先綁定的身分：Google Email 或 userId。姓名比對已移除
    //（H1）：同名、同音或顯示名稱可偽造，過去「唯一候選姓名即自動綁定」
    // 會讓攻擊者用同名 Google 帳號冒名綁定並點名。未綁定的學生請管理員
    // 在學生資料預填 googleEmail（或綁定 userId）；已綁錯的由管理員在
    // 學生編輯頁清空 Email／解綁（PATCH /api/students/[id]，會寫
    // student_email_unbind 稽核），不要讓受害者永久卡住。
    student = await prisma.student.findFirst({
      where: { googleEmail: { equals: userEmail, mode: "insensitive" } }
    })
    if (!student) {
      student = await prisma.student.findFirst({ where: { userId: guard.user.id } })
    }
    if (!student) {
      return error("Google 帳號尚未綁定學生資料，請聯絡課程管理員", 404, {
        ...requestMeta,
        code: "STUDENT_NOT_LINKED",
        courseId: session.courseId,
        ipAddress: clientIp.ipAddress,
        ipCountry
      })
    }
    if (student.googleEmail && normalizeEmail(student.googleEmail) !== userEmail) {
      return error("Google 帳號與學生資料不一致，請聯絡課程管理員", 409, {
        ...requestMeta,
        code: "STUDENT_ACCOUNT_MISMATCH",
        courseId: session.courseId,
        studentId: student.id,
        detail: { studentGoogleEmail: student.googleEmail }
      })
    }

    // 選課檢查在認領之前：未選課的已綁定帳號若先認領，會燒掉合法學生的
    // token（A-3／E-L1）。認領改在交易內、點名紀錄寫入前才做，見下。
    const enrollment = await prisma.courseEnrollment.findUnique({
      where: { studentId_courseId: { studentId: student.id, courseId: session.courseId } }
    })
    if (!enrollment)
      return error("學生未選修此課程", 404, {
        ...requestMeta,
        code: "NOT_ENROLLED",
        courseId: session.courseId,
        studentId: student.id
      })

    const existing = await prisma.attendanceRecord.findUnique({
      where: { sessionId_studentId: { sessionId: session.id, studentId: student.id } }
    })
    if (existing) {
      await safelyEnqueueRagicSync(session.id, student.id)
      return json({
        message: "已完成點名",
        status: existing.status,
        // 請假／缺席的紀錄可能保留先前的 attendedAt，顯示端一律依 status 決定是否揭露。
        attendedAt: isCheckedInAttendanceStatus(existing.status)
          ? toTaipeiIso(existing.attendedAt)
          : null,
        courseName: session.course.name,
        duplicate: true
      })
    }
    const ipShareLimit = await getIpShareLimit()
    const limitedIpAddress = ipShareLimit > 0 ? clientIp.ipAddress : null
    const attendee = student
    // 取得課程鎖後重查狀態，與封存共用同一個寫入順序。綁定、稽核和點名一起提交。
    const record = await withAuditTransaction(
      async (tx, audit) => {
        const course = await lockCourse(tx, session.courseId, "check-in")
        if (course?.status !== "active") {
          throw new ApiRouteError("課程已封存，無法點名", 403, {
            code: "SESSION_CLOSED",
            courseId: session.courseId,
            studentId: attendee.id
          })
        }
        if (limitedIpAddress) {
          // 相同場次、相同來源 IP 的計數與寫入必須依序完成。
          await tx.$queryRaw`
            SELECT 1 FROM pg_advisory_xact_lock(hashtext(${session.id}), hashtext(${limitedIpAddress}))
          `
        }
        // 多位學生可同時點名。自動逾時與其他場次狀態異動會等這筆交易結束。
        const [currentSession] = await tx.$queryRaw<LockedSession[]>`
          SELECT "status"::text AS "status", "courseId", "createdAt", "autoExpireMinutes",
                 "gracePeriodSeconds", "qrCodeValiditySeconds"
          FROM "attendance_sessions"
          WHERE "id" = ${session.id} FOR SHARE
        `
        const attendedAt = new Date()
        if (
          currentSession?.status !== "active" ||
          isPastSessionDeadline(currentSession, attendedAt.getTime())
        ) {
          throw new ApiRouteError("Session 已關閉", 403, {
            code: "SESSION_CLOSED",
            courseId: session.courseId,
            studentId: attendee.id
          })
        }
        assertCheckinToken(parsed.data.token, session.id, currentSession, attendedAt.getTime())

        // 選課交易內重查（E L2）：交易外的選課檢查與交易提交之間，
        // 學生可能被退選；只憑交易外的快照會讓已退選的學生完成點名。
        // 放在認領之前：退選的失敗嘗試不得燒掉 token。
        const enrollmentInTransaction = await tx.courseEnrollment.findUnique({
          where: {
            studentId_courseId: { studentId: attendee.id, courseId: session.courseId }
          }
        })
        if (!enrollmentInTransaction) {
          throw new ApiRouteError("學生未選修此課程", 404, {
            code: "NOT_ENROLLED",
            courseId: session.courseId,
            studentId: attendee.id
          })
        }

        if (limitedIpAddress) {
          const recentSameIp = await tx.attendanceRecord.count({
            where: {
              sessionId: session.id,
              ipAddress: limitedIpAddress,
              studentId: { not: attendee.id }
            }
          })
          if (recentSameIp >= ipShareLimit) {
            throw new ApiRouteError("此連線已為多位學生簽到，請改由本人裝置完成點名", 429, {
              code: "IP_SHARE_LIMIT_EXCEEDED",
              courseId: session.courseId,
              studentId: attendee.id,
              ipAddress: limitedIpAddress,
              ipCountry,
              detail: { ipShareLimit, recentSameIp }
            })
          }
        }

        // QR token 單次使用（H2）：認領必須在選課檢查、既有紀錄檢查、
        // 場次狀態重查與同 IP 上限檢查之後，且與點名紀錄寫入同一交易。
        // 放在交易外時，未選課／已有關閉場次／IP 超限的失敗嘗試都會先
        // 燒掉合法學生的 token；放在交易內時，交易失敗（重複提交、
        // IP 超限、綁定衝突…）認領一併回滾，token 可再用。同一 token
        // 已被其他帳號認領時拋錯拒絕；同一帳號重送（網路重試）放行，
        // 由既有去重邏輯回傳 duplicate。
        const claim = await claimQrToken(parsed.data.token, session.id, guard.user.id, tx as never)
        if (!claim.ok) {
          throw new ApiRouteError("此點名連結已被其他帳號使用，請重新掃描最新的 QR Code", 409, {
            code: "TOKEN_INVALID",
            courseId: session.courseId,
            studentId: attendee.id
          })
        }

        if (!attendee.userId || attendee.googleEmail !== userEmail) {
          const bindMethod = "email"
          const claimed = await tx.student.updateMany({
            where: {
              id: attendee.id,
              AND: [
                { OR: [{ userId: null }, { userId: guard.user.id }] },
                {
                  OR: [
                    { googleEmail: null },
                    { googleEmail: { equals: userEmail, mode: "insensitive" } }
                  ]
                }
              ]
            },
            data: { userId: guard.user.id, googleEmail: userEmail }
          })
          if (claimed.count !== 1) {
            throw new ApiRouteError("學生資料已綁定其他帳號，請聯絡課程管理員", 409, {
              code: "STUDENT_ALREADY_BOUND",
              courseId: session.courseId,
              studentId: attendee.id
            })
          }
          await audit({
            eventType: "student_email_bind",
            actorId: guard.user.id,
            actorEmail: userEmail,
            target: {
              studentId: attendee.id,
              studentCode: attendee.studentCode,
              studentName: attendee.name,
              bindMethod
            },
            oldValue: { googleEmail: attendee.googleEmail, userId: attendee.userId },
            newValue: {
              googleEmail: userEmail,
              userId: guard.user.id,
              bindMethod,
              ipAddress: clientIp.ipAddress,
              ipCountry,
              ipCountryName: ipinfo.ipCountryName,
              userAgent: request.headers.get("user-agent")
            },
            ipAddress: clientIp.ipAddress,
            userAgent: request.headers.get("user-agent")
          })
        }

        // FR-015: only the official start time determines whether attendance is late.
        const status = attendanceStatus(
          attendedAt,
          session.officialStartTime,
          session.course.lateThresholdMinutes
        )
        return tx.attendanceRecord.create({
          data: {
            sessionId: session.id,
            studentId: attendee.id,
            status,
            attendedAt,
            ipAddress: clientIp.ipAddress,
            ipCountry,
            ipCountryName: ipinfo.ipCountryName,
            userAgent
          }
        })
      },
      { isolationLevel: "ReadCommitted" }
    )
    await safelyEnqueueRagicSync(record.sessionId, record.studentId)
    return json({
      message: "點名成功",
      status: record.status,
      attendedAt: toTaipeiIso(record.attendedAt),
      courseName: session.course.name
    })
  } catch (cause) {
    // Concurrent duplicate submissions (e.g. network retries) race past the
    // "existing record" check above and hit the DB unique constraint instead —
    // the first submission already succeeded, so answer with the duplicate
    // wording (FR-013) rather than a 500.
    if (cause && typeof cause === "object" && "code" in cause && cause.code === "P2002") {
      try {
        // The P2002 came from inserting the attendance record, so the student
        // was already resolved and is guaranteed non-null at this point.
        const studentId = student?.id ?? ""
        const record = await prisma.attendanceRecord.findUnique({
          where: {
            sessionId_studentId: {
              sessionId: parsed.data.sessionId,
              studentId
            }
          },
          include: { session: { include: { course: true } } }
        })
        if (record) {
          await safelyEnqueueRagicSync(record.sessionId, record.studentId)
          return json({
            message: "已完成點名",
            status: record.status,
            attendedAt: isCheckedInAttendanceStatus(record.status)
              ? toTaipeiIso(record.attendedAt)
              : null,
            courseName: record.session.course.name,
            duplicate: true
          })
        }
      } catch (fallbackCause) {
        return handleRouteError(fallbackCause, requestMeta)
      }
    }
    return handleRouteError(cause, requestMeta)
  }
}
