import { getUserStreamSessionCheck } from "@/lib/auth-session"
import { generateToken } from "@/lib/hmac"
import { prisma } from "@/lib/prisma"
import { buildCheckinUrl, generateQRCodeDataURL } from "@/lib/qrcode"
import { expireSessionIfNeeded, isPastSessionDeadline } from "@/lib/session-expiry"
import { streamSignal } from "@/lib/stream-shutdown"

type Codes = Map<string, { qr: string; validUntil: number; version: number }>

// 只保留當前連線的 QR 圖片。名單與授權狀態一律從資料庫重新確認。
export async function handoffTasks(request: Request, userId: string, codes: Codes = new Map()) {
  const scope = {
    recipientId: userId,
    issuer: { role: "admin" as const },
    course: { status: "active" as const }
  }
  const grants = await prisma.rollCallHandoff.findMany({
    where: {
      ...scope,
      OR: [{ expiresAt: { gt: new Date() } }, { session: { status: "active" } }]
    },
    select: {
      id: true,
      courseId: true,
      course: { select: { name: true, startTime: true } },
      autoExpireMinutes: true,
      sessionId: true
    }
  })
  const tasks = []
  for (const grant of grants) {
    const task = {
      id: grant.id,
      name: grant.course.name,
      startTime: grant.course.startTime,
      minutes: grant.autoExpireMinutes
    }
    if (!grant.sessionId) {
      tasks.push({ ...task, live: null })
      continue
    }
    const session = await expireSessionIfNeeded(grant.sessionId)
    if (
      !session ||
      session.courseId !== grant.courseId ||
      session.status !== "active" ||
      isPastSessionDeadline(session)
    )
      continue
    const { id, qrCodeValiditySeconds, gracePeriodSeconds } = session
    let code = codes.get(id)
    if (!code || code.validUntil <= Date.now() || code.version !== session.updatedAt.getTime()) {
      const issued = Date.now()
      const url = buildCheckinUrl(
        request,
        id,
        generateToken(id, issued, qrCodeValiditySeconds),
        qrCodeValiditySeconds,
        gracePeriodSeconds
      )
      const qr = await generateQRCodeDataURL(url)
      code = {
        qr,
        validUntil: issued + qrCodeValiditySeconds * 1000,
        version: session.updatedAt.getTime()
      }
      codes.set(id, code)
    }
    const present = await prisma.attendanceRecord.count({
      where: {
        sessionId: id,
        status: { in: ["on_time", "late"] },
        student: { enrollments: { some: { courseId: grant.courseId } } }
      }
    })
    const valid = await prisma.rollCallHandoff.findFirst({
      where: {
        ...scope,
        id: grant.id,
        expiresAt: { gt: new Date() },
        sessionId: id,
        session: { status: "active", updatedAt: session.updatedAt }
      },
      select: { id: true }
    })
    if (valid && !isPastSessionDeadline(session))
      tasks.push({
        ...task,
        live: {
          qr: code.qr,
          present,
          validUntil: Math.min(
            code.validUntil,
            session.createdAt.getTime() + (session.autoExpireMinutes ?? 1440) * 60000
          )
        }
      })
  }

  return tasks
}

// 即時投影只給這個登入工作階段，關閉、登出或撤銷授權即清空投影。
export async function handoffStream(request: Request, userId: string) {
  const authorized = await getUserStreamSessionCheck(request, userId)
  const signal = streamSignal(request)
  const encoder = new TextEncoder()
  const codes: Codes = new Map()
  let stop: () => void
  const stream = new ReadableStream({
    start(controller) {
      let closed = false
      let timer: ReturnType<typeof setTimeout> | undefined
      function close() {
        if (closed) return
        closed = true
        clearTimeout(timer)
        signal.removeEventListener("abort", close)
        try {
          controller.close()
        } catch {
          /* Client disconnected. */
        }
      }
      stop = close
      signal.addEventListener("abort", close)
      if (signal.aborted) {
        close()
        return
      }
      async function refresh() {
        try {
          const tasks = await handoffTasks(request, userId, codes)
          const allowed = tasks.length > 0 && (await authorized())
          if (closed) return
          const now = Date.now()
          controller.enqueue(
            encoder.encode(
              `event: handoffs\ndata: ${JSON.stringify({ tasks: allowed ? tasks : [], now })}\n\n`
            )
          )
          if (!allowed) {
            close()
            return
          }
          const delays = tasks.flatMap((task) => (task.live ? [task.live.validUntil - now] : []))
          timer = setTimeout(refresh, Math.max(200, Math.min(2000, ...delays)))
        } catch {
          close()
        }
      }
      void refresh()
    },
    cancel() {
      stop?.()
    }
  })
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-store, no-transform",
      "X-Accel-Buffering": "no"
    }
  })
}
