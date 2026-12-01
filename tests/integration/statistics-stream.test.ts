import { beforeEach, describe, expect, it, vi } from "vitest"

const getCourseStatistics = vi.hoisted(() => vi.fn())
const findSession = vi.hoisted(() => vi.fn())
const requestUrl = "http://localhost:3000/api/courses/course-1/statistics/stream"
const headers = { cookie: "authjs.session-token=test-admin-session" }

vi.mock("@/lib/api", () => ({
  requireStaff: vi.fn(async () => ({
    user: {
      id: "admin-1",
      email: "admin@example.edu",
      role: "admin",
      permissions: {},
      restrictedCourseIds: null
    }
  })),
  courseAccessError: vi.fn(() => null)
}))
vi.mock("@/lib/course-statistics", () => ({ getCourseStatistics }))
vi.mock("@/lib/prisma", () => ({ prisma: { session: { findUnique: findSession } } }))

import { GET } from "@/app/api/courses/[id]/statistics/stream/route"

const routeParams = (id = "course-1") => ({ params: Promise.resolve({ id }) })

beforeEach(() => {
  vi.clearAllMocks()
  findSession.mockResolvedValue({
    expires: new Date(Date.now() + 60_000),
    user: { role: "admin", courseAccess: [] }
  })
})

describe("GET /api/courses/[id]/statistics/stream", () => {
  it("closes without polling when the course has no active session", async () => {
    getCourseStatistics.mockResolvedValue({
      hasActiveSession: false,
      data: { courseId: "course-1", totalSessions: 1, students: [] }
    })

    const response = await GET(new Request(requestUrl, { headers }), routeParams())

    expect(response).toBeDefined()
    if (!response) throw new Error("Expected a stream response")
    expect(response.status).toBe(200)
    expect(await response.text()).toContain("event: statistics_stream_closed")
    expect(getCourseStatistics).toHaveBeenCalledTimes(1)
  })

  it("emits a snapshot while a session is active and closes on abort", async () => {
    getCourseStatistics.mockResolvedValue({
      hasActiveSession: true,
      data: { courseId: "course-1", totalSessions: 1, students: [] }
    })
    const abortController = new AbortController()
    const response = await GET(
      new Request(requestUrl, {
        headers,
        signal: abortController.signal
      }),
      routeParams()
    )
    expect(response).toBeDefined()
    if (!response) throw new Error("Expected a stream response")
    const reader = response.body?.getReader()
    expect(reader).toBeDefined()

    const firstChunk = await reader?.read()
    const text = new TextDecoder().decode(firstChunk?.value)
    expect(text).toContain("event: statistics_update")
    expect(text).toContain('"courseId":"course-1"')

    abortController.abort()
    await reader?.read()
  })

  it("stops sending snapshots when the original administrator session is revoked", async () => {
    vi.useFakeTimers()
    const abort = new AbortController()
    try {
      getCourseStatistics.mockResolvedValue({
        hasActiveSession: true,
        data: { courseId: "course-1", totalSessions: 1, students: [] }
      })
      const response = await GET(
        new Request(requestUrl, { headers, signal: abort.signal }),
        routeParams()
      )
      if (!response?.body) throw new Error("Expected a stream response body")
      const reader = response.body.getReader()
      const first = await reader.read()
      expect(new TextDecoder().decode(first.value)).toContain("event: statistics_update")

      findSession.mockResolvedValue(null)
      getCourseStatistics.mockResolvedValue({
        hasActiveSession: true,
        data: { courseId: "course-1", totalSessions: 2, students: [] }
      })
      await vi.advanceTimersByTimeAsync(2000)
      expect(await reader.read()).toMatchObject({ done: true })
    } finally {
      abort.abort()
      vi.useRealTimers()
    }
  })
})
