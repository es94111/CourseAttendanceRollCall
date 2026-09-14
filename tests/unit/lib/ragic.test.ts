import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { getRagicConfig, upsertRagicAttendance } from "@/lib/ragic"
import { type RagicAttendanceSnapshot, toRagicFieldValues } from "@/lib/ragic-sync"

const ragicEnvironmentNames = [
  "RAGIC_ENABLED",
  "RAGIC_BASE_URL",
  "RAGIC_API_KEY",
  "RAGIC_ACCOUNT",
  "RAGIC_TAB_ID",
  "RAGIC_SHEET_ID",
  "RAGIC_API_VERSION",
  "RAGIC_TIMEOUT_MS",
  "RAGIC_FIELD_COURSE_NAME",
  "RAGIC_FIELD_COURSE_ID",
  "RAGIC_FIELD_SESSION_ID",
  "RAGIC_FIELD_STUDENT_ID",
  "RAGIC_FIELD_STUDENT_CODE",
  "RAGIC_FIELD_STUDENT_NAME",
  "RAGIC_FIELD_SESSION_DATE",
  "RAGIC_FIELD_STATUS",
  "RAGIC_FIELD_ATTENDED_AT",
  "RAGIC_FIELD_IS_MANUAL",
  "RAGIC_FIELD_EXTERNAL_KEY",
  "RAGIC_FIELD_LAST_SYNCED_AT"
]

const originalEnvironment = new Map<string, string | undefined>()

beforeEach(() => {
  for (const name of ragicEnvironmentNames) originalEnvironment.set(name, process.env[name])
  process.env.RAGIC_ENABLED = "true"
  process.env.RAGIC_BASE_URL = "https://www.ragic.com"
  process.env.RAGIC_API_KEY = "test-ragic-api-key"
  process.env.RAGIC_ACCOUNT = "demo"
  process.env.RAGIC_TAB_ID = "attendance"
  process.env.RAGIC_SHEET_ID = "1"
  process.env.RAGIC_API_VERSION = "2025-01-01"
  process.env.RAGIC_TIMEOUT_MS = "1000"
  for (let fieldId = 1; fieldId <= 12; fieldId += 1) {
    const name = ragicEnvironmentNames[8 + fieldId - 1]
    if (name) process.env[name] = String(1000000 + fieldId)
  }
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

describe("Ragic API client", () => {
  it("finds an existing external key and updates the same record", async () => {
    const fetchMock = vi.fn()
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ "42": { _ragicId: 42, "1000011": "session:student" } }), {
        status: 200
      })
    )
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ status: "SUCCESS" }), { status: 200 })
    )
    vi.stubGlobal("fetch", fetchMock)

    const result = await upsertRagicAttendance("session:student", { "1000001": "value" })

    expect(result).toEqual({ recordId: "42", created: false })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const firstRequest = fetchMock.mock.calls[0]
    expect(String(firstRequest[0])).toContain("where=1000011%2Ceq%2Csession%3Astudent")
    expect(firstRequest[1].headers.Authorization).toBe("Basic test-ragic-api-key")
    expect(fetchMock.mock.calls[1][1].method).toBe("PATCH")
    expect(fetchMock.mock.calls[1][1].body).toBe(JSON.stringify({ "1000001": "value" }))
  })

  it("creates a record and queries its external key when the create response has no id", async () => {
    const fetchMock = vi.fn()
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 200 }))
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ status: "SUCCESS", msg: "created" }), { status: 200 })
    )
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ "57": { _ragicId: 57 } }), { status: 200 })
    )
    vi.stubGlobal("fetch", fetchMock)

    const result = await upsertRagicAttendance("session:student", { "1000001": "value" })

    expect(result).toEqual({ recordId: "57", created: true })
    expect(fetchMock.mock.calls[1][1].method).toBe("POST")
    expect(String(fetchMock.mock.calls[1][0])).toContain("/demo/attendance/1")
  })

  it("does not include the API key in configuration errors", () => {
    delete process.env.RAGIC_FIELD_EXTERNAL_KEY
    try {
      getRagicConfig()
      throw new Error("expected getRagicConfig to throw")
    } catch (cause) {
      expect(cause).toBeInstanceOf(Error)
      const message = (cause as Error).message
      expect(message).toContain("RAGIC_FIELD_EXTERNAL_KEY")
      expect(message).not.toContain("test-ragic-api-key")
    }
  })
})

describe("Ragic attendance mapping", () => {
  const config = {
    enabled: true,
    baseUrl: "https://www.ragic.com",
    apiKey: "not-used-in-mapping",
    account: "demo",
    tabId: "attendance",
    sheetId: "1",
    apiVersion: "2025-01-01",
    timeoutMs: 1000,
    freeRecordLimit: 1000,
    fields: {
      courseName: "1",
      courseId: "2",
      sessionId: "3",
      studentId: "4",
      studentCode: "5",
      studentName: "6",
      sessionDate: "7",
      status: "8",
      attendedAt: "9",
      isManual: "10",
      externalKey: "11",
      lastSyncedAt: "12"
    }
  }

  function snapshot(overrides: Partial<RagicAttendanceSnapshot> = {}): RagicAttendanceSnapshot {
    return {
      courseName: "數位光學",
      courseId: "course-1",
      sessionId: "session-1",
      studentId: "student-1",
      studentCode: "312001",
      studentName: "王小明",
      sessionDate: "2026-09-15",
      status: "on_time",
      attendedAt: new Date("2026-09-14T16:30:00.000Z"),
      isManual: false,
      externalKey: "session-1:student-1",
      lastSyncedAt: new Date("2026-09-14T16:31:00.000Z"),
      ...overrides
    }
  }

  it("uses Taiwan local time and clears attendedAt for absent records", () => {
    const values = toRagicFieldValues(snapshot({ status: "absent" }), config)

    expect(values["7"]).toBe("2026-09-15")
    expect(values["8"]).toBe("缺席")
    expect(values["9"]).toBe("")
    expect(values["12"]).toBe("2026-09-15 00:31:00")
  })

  it("keeps the actual attendedAt for late check-ins and clears it for leave", () => {
    const lateValues = toRagicFieldValues(snapshot({ status: "late" }), config)
    const leaveValues = toRagicFieldValues(snapshot({ status: "leave" }), config)

    expect(lateValues["8"]).toBe("遲到")
    expect(lateValues["9"]).toBe("2026-09-15 00:30:00")
    expect(leaveValues["8"]).toBe("請假")
    expect(leaveValues["9"]).toBe("")
  })
})
