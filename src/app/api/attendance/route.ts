import { error, handleRouteError, json, parseJson, requireUser } from "@/lib/api"
import { withAuditTransaction } from "@/lib/audit"
import { evaluateConnectionAccess } from "@/lib/connection-access"
import { normalizeEmail } from "@/lib/email"
import { verifyToken } from "@/lib/hmac"
import { lookupIpinfo } from "@/lib/ipinfo"
import { prisma } from "@/lib/prisma"
import { safelyEnqueueRagicSync } from "@/lib/ragic-sync"
import { getClientIpMetadata } from "@/lib/request-ip"
import { attendanceStatus, expireSessionIfNeeded } from "@/lib/session-expiry"
import { isCheckedInAttendanceStatus } from "@/lib/status-label"
import { getIpShareLimit } from "@/lib/system-settings"
import { toTaipeiIso } from "@/lib/time"
import { attendanceSchema } from "@/lib/validation"

/** 學生在本流程中被其他帳號搶先綁定；用例外讓交易回滾後再回覆 409。 */
class StudentBindingConflict extends Error {
  constructor() {
    super("student already bound")
    this.name = "StudentBindingConflict"
  }
}

export async function POST(request: Request) {
  const guard = await requireUser()
  if ("response" in guard) return guard.response
  const parsed = await parseJson(request, attendanceSchema)
  if ("response" in parsed) return parsed.response
  // 共用的錯誤情境欄位：每個 error() 呼叫都會補上目前已知的資訊，
  // 讓管理後台「錯誤紀錄」頁面能看出是哪個 Session／學生／裝置發生問題。
  const requestMeta = {
    path: "/api/attendance",
    method: "POST",
    sessionId: parsed.data.sessionId,
    userId: guard.user.id,
    userEmail: guard.user.email
  }
  const userAgent = request.headers.get("user-agent")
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
    const tokenResult = verifyToken(
      parsed.data.token,
      session.gracePeriodSeconds,
      Date.now(),
      session.qrCodeValiditySeconds
    )
    if (!tokenResult.valid || tokenResult.sessionId !== parsed.data.sessionId) {
      return error("點名連結已失效，請重新掃描最新的 QR Code", 400, {
        ...requestMeta,
        code: "TOKEN_INVALID",
        courseId: session.courseId,
        detail: {
          qrCodeValiditySeconds: session.qrCodeValiditySeconds,
          gracePeriodSeconds: session.gracePeriodSeconds
        }
      })
    }
    if (session.status !== "active")
      return error("Session 已關閉", 403, {
        ...requestMeta,
        code: "SESSION_CLOSED",
        courseId: session.courseId,
        detail: { sessionStatus: session.status }
      })
    const clientIp = getClientIpMetadata(request.headers)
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
    let matchedByName = false
    // Resolve by the current Google email first. A userId can remain attached
    // to an older roster entry, and an unordered OR query may return that row
    // even when the email points to the student's current roster entry.
    student = await prisma.student.findFirst({
      where: { googleEmail: { equals: userEmail, mode: "insensitive" } }
    })
    if (!student) {
      student = await prisma.student.findFirst({ where: { userId: guard.user.id } })
    }
    if (!student) {
      // Deliberate design: admins may not preset googleEmail, so allow binding
      // by matching the Google account's display name against unbound roster
      // entries in this course — but only when the match is unambiguous
      // (exactly one candidate). Guarded below: binding is claim-based with
      // audit tagging, and only reaches entries no other account holds.
      const displayName = guard.user.name?.trim()
      if (displayName) {
        const nameCandidates = await prisma.student.findMany({
          where: {
            userId: null,
            googleEmail: null,
            name: { equals: displayName, mode: "insensitive" },
            enrollments: { some: { courseId: session.courseId } }
          }
        })
        if (nameCandidates.length === 1) {
          student = nameCandidates[0]
          matchedByName = true
        }
      }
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
    if (ipShareLimit > 0 && clientIp.ipAddress) {
      const recentSameIp = await prisma.attendanceRecord.count({
        where: {
          sessionId: session.id,
          ipAddress: clientIp.ipAddress,
          studentId: { not: student.id }
        }
      })
      if (recentSameIp >= ipShareLimit) {
        return error("此連線已為多位學生簽到，請改由本人裝置完成點名", 429, {
          ...requestMeta,
          code: "IP_SHARE_LIMIT_EXCEEDED",
          courseId: session.courseId,
          studentId: student.id,
          ipAddress: clientIp.ipAddress,
          ipCountry,
          detail: { ipShareLimit, recentSameIp }
        })
      }
    }
    let bindMethod: "email" | "name_match" = "email"
    if (!student.userId || student.googleEmail !== userEmail) {
      bindMethod = matchedByName ? "name_match" : "email"
      // 交易回呼內不會保留 let 變數的窄化結果，先固定成 const 供交易使用。
      const boundStudent = student
      // 綁定與稽核同一交易：稽核失敗時綁定會回滾，不會出現已綁定卻沒有紀錄的學生資料。
      const bindConflict = { ...requestMeta, code: "STUDENT_ALREADY_BOUND" as const }
      try {
        await withAuditTransaction(async (tx, audit) => {
          const claimed = await tx.student.updateMany({
            where: {
              id: boundStudent.id,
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
          if (claimed.count !== 1) throw new StudentBindingConflict()
          await audit({
            eventType: "student_email_bind",
            actorId: guard.user.id,
            actorEmail: userEmail,
            target: {
              studentId: boundStudent.id,
              studentCode: boundStudent.studentCode,
              studentName: boundStudent.name,
              bindMethod
            },
            oldValue: { googleEmail: boundStudent.googleEmail, userId: boundStudent.userId },
            newValue: {
              googleEmail: userEmail,
              userId: guard.user.id,
              bindMethod,
              ipAddress: clientIp.ipAddress,
              ipCountry,
              ipCountryName: ipinfo.ipCountryName,
              userAgent: request.headers.get("user-agent")
            }
          })
        })
      } catch (cause) {
        if (cause instanceof StudentBindingConflict) {
          return error("學生資料已綁定其他帳號，請聯絡課程管理員", 409, {
            ...bindConflict,
            courseId: session.courseId,
            studentId: student.id
          })
        }
        throw cause
      }
    }

    const attendedAt = new Date()
    // FR-015: officialStartTime is the sole late-judgment baseline — the admin
    // may open the QR session before or after the official class start.
    const status = attendanceStatus(
      attendedAt,
      session.officialStartTime,
      session.course.lateThresholdMinutes
    )
    const record = await prisma.attendanceRecord.create({
      data: {
        sessionId: session.id,
        studentId: student.id,
        status,
        attendedAt,
        ipAddress: clientIp.ipAddress,
        ipCountry,
        ipCountryName: ipinfo.ipCountryName,
        userAgent: request.headers.get("user-agent")
      }
    })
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
