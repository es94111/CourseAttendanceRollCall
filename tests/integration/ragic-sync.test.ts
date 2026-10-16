import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const prismaMock = vi.hoisted(() => ({
  ragicSyncJob: {
    findUnique: vi.fn(),
    updateMany: vi.fn(),
    findMany: vi.fn(),
    createMany: vi.fn()
  },
  attendanceSession: { findUnique: vi.fn() },
  student: { findUnique: vi.fn() },
  attendanceRecord: { findUnique: vi.fn(), findMany: vi.fn() }
}))

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))
vi.mock("@/lib/audit", () => ({
  writeAuditLogBestEffort: vi.fn(async () => ({}))
}))
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), info: vi.fn() } }))

import {
  enqueueSessionRagicSyncBatch,
  MAX_JOB_ATTEMPTS,
  processRagicSyncJob,
  processRagicSyncJobs
} from "@/lib/ragic-sync"

const ragicFieldEnvironmentNames = [
  "RAGIC_FIELD_COURSE_NAME",
  "RAGIC_FIELD_COURSE_ID",
  "RAGIC_FIELD_SESSION_ID",
  "RAGIC_FIELD_STUDENT_ID",
  "RAGIC_FIELD_STUDENT_CODE",
  "RAGIC_FIELD_STUDENT_NAME",
  "RAGIC_FIELD_SESSION_DATE",
  "RAGIC_FIELD_SESSION_STATUS",
  "RAGIC_FIELD_STATUS",
  "RAGIC_FIELD_ATTENDED_AT",
  "RAGIC_FIELD_IS_MANUAL",
  "RAGIC_FIELD_SYNC_KEY",
  "RAGIC_FIELD_LAST_SYNCED_AT"
]

const ragicEnvironmentNames = [
  "RAGIC_ENABLED",
  "RAGIC_BASE_URL",
  "RAGIC_API_KEY",
  "RAGIC_ACCOUNT",
  "RAGIC_TAB_FOLDER",
  "RAGIC_SHEET_INDEX",
  "RAGIC_WORKER_TOKEN",
  "RAGIC_WORKER_BATCH_SIZE",
  "RAGIC_API_VERSION",
  "RAGIC_TIMEOUT_MS",
  ...ragicFieldEnvironmentNames
]

const originalEnvironment = new Map<string, string | undefined>()

beforeEach(() => {
  vi.clearAllMocks()
  for (const name of ragicEnvironmentNames) originalEnvironment.set(name, process.env[name])
  process.env.RAGIC_ENABLED = "true"
  process.env.RAGIC_BASE_URL = "https://www.ragic.com"
  process.env.RAGIC_API_KEY = "test-ragic-api-key"
  process.env.RAGIC_ACCOUNT = "demo"
  process.env.RAGIC_TAB_FOLDER = "attendance"
  process.env.RAGIC_SHEET_INDEX = "1"
  process.env.RAGIC_API_VERSION = "2025-01-01"
  process.env.RAGIC_TIMEOUT_MS = "1000"
  for (const [index, name] of ragicFieldEnvironmentNames.entries()) {
    process.env[name] = String(1000001 + index)
  }

  prismaMock.ragicSyncJob.findUnique.mockResolvedValue({
    id: "job-1",
    externalKey: "session-1:student-1",
    sessionId: "session-1",
    studentId: "student-1",
    ragicRecordId: null,
    session: { courseId: "course-1" }
  })
  prismaMock.ragicSyncJob.updateMany.mockResolvedValue({ count: 1 })
  prismaMock.attendanceSession.findUnique.mockResolvedValue({
    id: "session-1",
    courseId: "course-1",
    status: "closed",
    officialStartTime: new Date("2026-09-14T16:00:00.000Z"),
    course: { name: "數位光學" }
  })
  prismaMock.student.findUnique.mockResolvedValue({
    id: "student-1",
    studentCode: "312001",
    name: "王小明"
  })
  prismaMock.attendanceRecord.findUnique.mockResolvedValue({
    id: "attendance-1",
    sessionId: "session-1",
    studentId: "student-1",
    status: "on_time",
    attendedAt: new Date("2026-09-14T16:03:27.000Z"),
    isManual: false
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  for (const name of ragicEnvironmentNames) {
    const value = originalEnvironment.get(name)
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  originalEnvironment.clear()
})

describe("Ragic sync job", () => {
  it("upserts the attendedAt value and marks the job successful", async () => {
    const fetchMock = vi.fn()
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 200 }))
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ "42": { _ragicId: 42 } }), { status: 200 })
    )
    vi.stubGlobal("fetch", fetchMock)

    const result = await processRagicSyncJob("job-1")

    expect(result).toEqual({ status: "success", recordId: "42" })
    expect(fetchMock.mock.calls[1][1].body).toContain("2026-09-15 00:03:27")
    expect(prismaMock.ragicSyncJob.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { id: "job-1", status: "syncing" },
        data: expect.objectContaining({ status: "success", ragicRecordId: "42" })
      })
    )
  })

  it("marks a timeout as failed without throwing it into the source attendance flow", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("socket timeout"))
    vi.stubGlobal("fetch", fetchMock)

    const result = await processRagicSyncJob("job-1")

    expect(result?.status).toBe("failed")
    expect(prismaMock.ragicSyncJob.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { id: "job-1", status: "syncing" },
        data: expect.objectContaining({
          status: "failed",
          permanentFailure: false,
          lastError: "Ragic API network error"
        })
      })
    )
  })

  it("flags a Ragic rejection as a permanent failure", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ status: "ERROR", msg: "欄位格式錯誤" }), { status: 400 })
      )
    vi.stubGlobal("fetch", fetchMock)

    const result = await processRagicSyncJob("job-1")

    expect(result).toEqual({
      status: "failed",
      error: "Ragic API 400: 欄位格式錯誤",
      permanentFailure: true
    })
    expect(prismaMock.ragicSyncJob.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "failed", permanentFailure: true })
      })
    )
  })
})

describe("Ragic sync job selection", () => {
  it("skips permanently failed and exhausted jobs by default", async () => {
    prismaMock.ragicSyncJob.findMany.mockResolvedValue([])

    await processRagicSyncJobs({}, { limit: 25 })

    expect(prismaMock.ragicSyncJob.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ["pending", "failed"] },
          permanentFailure: false,
          attempts: { lt: MAX_JOB_ATTEMPTS }
        })
      })
    )
  })

  it("only reclaims stale syncing jobs well after the cron worker gives up", async () => {
    prismaMock.ragicSyncJob.findMany.mockResolvedValue([])

    const startedAt = Date.now()
    await processRagicSyncJobs({}, { limit: 25 })

    const where = prismaMock.ragicSyncJob.updateMany.mock.calls[0][0].where
    expect(where.status).toBe("syncing")
    // cron worker（scripts/ragic-sync-cron.mjs）最多等 10 分鐘；門檻若等於或小於它，
    // 下一個 tick 會把還在跑的批次重設為可重試並再次搶佔，造成 Ragic 重複列。
    const staleBefore = where.lastAttemptAt.lt.getTime()
    expect(startedAt - staleBefore).toBeGreaterThan(10 * 60_000)
  })

  it("includes exhausted jobs for manual administrator retries", async () => {
    prismaMock.ragicSyncJob.findMany.mockResolvedValue([])

    await processRagicSyncJobs({}, { includeExhausted: true })

    const where = prismaMock.ragicSyncJob.findMany.mock.calls[0][0].where
    expect(where.permanentFailure).toBeUndefined()
    expect(where.attempts).toBeUndefined()
  })
})

describe("Ragic session batch enqueue", () => {
  it("queues absent students without attendance records", async () => {
    prismaMock.ragicSyncJob.createMany.mockResolvedValue({ count: 3 })
    prismaMock.ragicSyncJob.updateMany.mockResolvedValue({ count: 3 })
    prismaMock.attendanceRecord.findMany.mockResolvedValue([
      { id: "attendance-1", studentId: "student-1" }
    ])

    const result = await enqueueSessionRagicSyncBatch("session-1", [
      "student-1",
      "student-2",
      "student-3"
    ])

    expect(result).toEqual({ queued: 3 })
    expect(prismaMock.ragicSyncJob.createMany).toHaveBeenCalledTimes(1)
    expect(prismaMock.ragicSyncJob.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          externalKey: "session-1:student-1",
          attendanceRecordId: "attendance-1",
          studentId: "student-1"
        }),
        expect.objectContaining({
          externalKey: "session-1:student-2",
          attendanceRecordId: null,
          studentId: "student-2"
        }),
        expect.objectContaining({
          externalKey: "session-1:student-3",
          attendanceRecordId: null,
          studentId: "student-3"
        })
      ],
      skipDuplicates: true
    })
  })

  it("resets the retry budget so re-queued jobs are processed again", async () => {
    prismaMock.ragicSyncJob.createMany.mockResolvedValue({ count: 1 })
    prismaMock.ragicSyncJob.updateMany.mockResolvedValue({ count: 1 })
    prismaMock.attendanceRecord.findMany.mockResolvedValue([])

    await enqueueSessionRagicSyncBatch("session-1", ["student-1"])

    expect(prismaMock.ragicSyncJob.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          entityType: "attendance",
          sessionId: "session-1",
          studentId: { in: ["student-1"] }
        },
        data: expect.objectContaining({
          status: "pending",
          attempts: 0,
          permanentFailure: false,
          lastError: null
        })
      })
    )
  })
})
