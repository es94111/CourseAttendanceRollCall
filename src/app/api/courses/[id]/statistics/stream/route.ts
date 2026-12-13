import { courseAccessError, requireStaff } from "@/lib/api"
import { getStaffStreamSessionCheck } from "@/lib/auth-session"
import { getCourseStatistics } from "@/lib/course-statistics"
import { streamSignal } from "@/lib/stream-shutdown"

export async function GET(request: Request, props: any) {
  const params = await props.params
  const guard = await requireStaff("GET")
  if ("response" in guard) return guard.response
  const accessError = courseAccessError(guard.user, params.id)
  if (accessError) return accessError
  const isAuthorized = await getStaffStreamSessionCheck(request, guard.user.id, params.id)
  const signal = streamSignal(request)
  const encoder = new TextEncoder()
  let closeStream: (() => void) | undefined
  const stream = new ReadableStream({
    start(controller) {
      let interval: ReturnType<typeof setInterval> | null = null
      let closed = false
      let running = false
      let lastPayload = ""

      const close = () => {
        if (closed) return
        closed = true
        if (interval) clearInterval(interval)
        signal.removeEventListener("abort", close)
        try {
          controller.close()
        } catch {
          // The client may have disconnected while a database query was running.
        }
      }
      closeStream = close

      const emit = (name: string, data: unknown) => {
        if (closed) return false
        try {
          controller.enqueue(encoder.encode(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`))
          return true
        } catch {
          close()
          return false
        }
      }

      const send = async () => {
        if (closed || running) return
        running = true
        try {
          const result = await getCourseStatistics(params.id)
          if (closed) return
          if (!(await isAuthorized())) {
            close()
            return
          }
          if (!result.hasActiveSession) {
            emit("statistics_stream_closed", { reason: "no_active_session" })
            close()
            return
          }
          const payload = JSON.stringify(result.data)
          if (payload !== lastPayload) {
            lastPayload = payload
            emit("statistics_update", result.data)
          }
        } catch {
          emit("statistics_stream_closed", { reason: "query_error" })
          close()
        } finally {
          running = false
        }
      }

      signal.addEventListener("abort", close)
      if (signal.aborted) {
        close()
        return
      }
      interval = setInterval(() => void send(), 2000)
      void send()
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
