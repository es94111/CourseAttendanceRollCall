import { error, requireStaff, sessionAccessError } from "@/lib/api"
import { getStaffStreamSessionCheck } from "@/lib/auth-session"
import { generateToken } from "@/lib/hmac"
import { prisma } from "@/lib/prisma"
import { buildCheckinUrl, generateQRCodeDataURL } from "@/lib/qrcode"
import { tallyRollCall } from "@/lib/rollcall-summary"
import { expireSessionIfNeeded } from "@/lib/session-expiry"
import { streamSignal } from "@/lib/stream-shutdown"

function event(name: string, data: unknown) {
  return `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`
}

async function attendanceCountEvent(sessionId: string) {
  const detail = await prisma.attendanceSession.findUnique({
    where: { id: sessionId },
    select: { course: { select: { enrollments: { select: { studentId: true } } } } }
  })
  if (!detail) return null
  const students = detail.course.enrollments.map((e) => e.studentId)
  const where = { sessionId, studentId: { in: students } }
  const [rows, latest] = await Promise.all([
    prisma.attendanceRecord.groupBy({ by: ["status"], where, _count: { _all: true } }),
    prisma.attendanceRecord.findFirst({
      where: { ...where, status: { in: ["on_time", "late"] } },
      select: {
        status: true,
        attendedAt: true,
        student: { select: { name: true, studentCode: true } }
      },
      orderBy: { attendedAt: { sort: "desc", nulls: "last" } }
    })
  ])
  const stats = tallyRollCall(
    rows.map((r) => ({ status: r.status, count: r._count._all })),
    students.length
  )
  return event("attendance_count", {
    sessionId,
    ...stats,
    latest: latest
      ? {
          studentName: latest.student.name,
          studentCode: latest.student.studentCode,
          status: latest.status,
          attendedAt: latest.attendedAt?.toISOString() ?? null
        }
      : null
  })
}

export async function GET(request: Request, props: any) {
  const params = await props.params
  const guard = await requireStaff("GET")
  if ("response" in guard) return guard.response
  const sessionCourse = await prisma.attendanceSession.findUnique({
    where: { id: params.id },
    select: { courseId: true }
  })
  if (!sessionCourse) return error("點名 Session 不存在", 404)
  const accessError = sessionAccessError(guard.user, sessionCourse.courseId)
  if (accessError) return accessError
  const isAuthorized = await getStaffStreamSessionCheck(
    request,
    guard.user.id,
    sessionCourse.courseId
  )
  // 此串流同時承載兩種事件：attendance_count／session_status_changed 是所有
  // 有課程存取權的工作人員都需要的即時狀態（SessionControls 沒有輪詢備援）；
  // qrcode_update 帶有有效簽到 token，等同持續發行 QR Code，必須另外具備
  // session_open 權限才發送，且串流中被收回時即停止發送（串流本身不中斷）。
  const canIssueQr = await getStaffStreamSessionCheck(
    request,
    guard.user.id,
    sessionCourse.courseId,
    "session_open"
  )
  const signal = streamSignal(request)
  const encoder = new TextEncoder()
  let closeStream: (() => void) | undefined
  const stream = new ReadableStream({
    async start(controller) {
      let timeout: ReturnType<typeof setTimeout> | null = null
      let closed = false
      const close = () => {
        if (closed) return
        closed = true
        if (timeout) clearTimeout(timeout)
        signal.removeEventListener("abort", close)
        try {
          controller.close()
        } catch {
          // Client disconnected while the server was preparing the next SSE event.
        }
      }
      closeStream = close
      const enqueue = (payload: string) => {
        if (closed) return false
        try {
          controller.enqueue(encoder.encode(payload))
          return true
        } catch {
          close()
          return false
        }
      }
      const enqueueAuthorized = async (payload: string) => {
        if (closed) return false
        try {
          if (await isAuthorized()) return enqueue(payload)
        } catch {
          // 資料庫無法確認權限時也關閉連線。
        }
        close()
        return false
      }
      signal.addEventListener("abort", close)
      if (signal.aborted) {
        close()
        return
      }
      const sendQr = async () => {
        try {
          if (closed) return
          const session = await expireSessionIfNeeded(params.id)
          if (closed) return
          if (!session) {
            close()
            return
          }
          if (session.status !== "active") {
            await enqueueAuthorized(
              event("session_status_changed", {
                sessionId: params.id,
                oldStatus: "active",
                newStatus: session.status,
                changedAt: new Date().toISOString()
              })
            )
            close()
            return
          }

          const validityMs = session.qrCodeValiditySeconds * 1000
          const issuedAt = Date.now()
          const token = generateToken(params.id, issuedAt, session.qrCodeValiditySeconds)
          const expiresAt = new Date(issuedAt + validityMs)
          const checkinUrl = buildCheckinUrl(
            request,
            params.id,
            token,
            session.qrCodeValiditySeconds,
            session.gracePeriodSeconds
          )
          const qrcodeDataUrl = await generateQRCodeDataURL(checkinUrl)
          const qrAllowed = await canIssueQr().catch(() => false)
          if (
            qrAllowed &&
            !(await enqueueAuthorized(
              event("qrcode_update", {
                token,
                checkinUrl,
                qrcodeDataUrl,
                slot: Math.floor(issuedAt / validityMs),
                expiresAt: expiresAt.toISOString(),
                validitySeconds: session.qrCodeValiditySeconds,
                remainingSeconds: Math.max(0, Math.ceil((expiresAt.getTime() - Date.now()) / 1000))
              })
            ))
          ) {
            return
          }

          if (!closed) {
            timeout = setTimeout(
              () => void sendQr(),
              Math.max(5, session.qrCodeValiditySeconds) * 1000
            )
          }
          void attendanceCountEvent(params.id)
            .then(async (payload) => {
              if (payload) await enqueueAuthorized(payload)
            })
            .catch(() => {
              // QR rotation should not be blocked by attendance summary refresh.
            })
        } catch {
          close()
        }
      }
      await sendQr()
    },
    cancel() {
      closeStream?.()
    }
  })
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive"
    }
  })
}
