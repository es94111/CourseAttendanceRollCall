import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  getRagicCapacity,
  getRagicConfig,
  resetRagicCapacityCache,
  upsertRagicAttendance
} from "@/lib/ragic"
import { type RagicAttendanceSnapshot, toRagicFieldValues } from "@/lib/ragic-sync"

const ragicEnvironmentNames = [
  "RAGIC_ENABLED",
  "RAGIC_BASE_URL",
  "RAGIC_API_KEY",
  "RAGIC_ACCOUNT",
  "RAGIC_TAB_FOLDER",
  "RAGIC_SHEET_INDEX",
  "RAGIC_API_VERSION",
  "RAGIC_TIMEOUT_MS",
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

const originalEnvironment = new Map<string, string | undefined>()

beforeEach(() => {
  for (const name of ragicEnvironmentNames) originalEnvironment.set(name, process.env[name])
  process.env.RAGIC_ENABLED = "true"
  process.env.RAGIC_BASE_URL = "https://www.ragic.com"
  process.env.RAGIC_API_KEY = "test-ragic-api-key"
  process.env.RAGIC_ACCOUNT = "demo"
  process.env.RAGIC_TAB_FOLDER = "attendance"
  process.env.RAGIC_SHEET_INDEX = "1"
  process.env.RAGIC_API_VERSION = "2025-01-01"
  process.env.RAGIC_TIMEOUT_MS = "1000"
  for (let fieldId = 1; fieldId <= 13; fieldId += 1) {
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
      new Response(JSON.stringify({ "42": { _ragicId: 42, "1000012": "session:student" } }), {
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
    expect(String(firstRequest[0])).toContain("where=1000012%2Ceq%2Csession%3Astudent")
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

  it("rejects a non-Ragic API host", () => {
    process.env.RAGIC_BASE_URL = "https://example.com"
    expect(() => getRagicConfig()).toThrow("Ragic 官方網域")
  })

  it("rejects userinfo in the base URL (B Low-3)", () => {
    process.env.RAGIC_BASE_URL = "https://user:pass@www.ragic.com"
    expect(() => getRagicConfig()).toThrow("RAGIC_BASE_URL 不可包含帳密")
    process.env.RAGIC_BASE_URL = "https://user@www.ragic.com"
    expect(() => getRagicConfig()).toThrow("RAGIC_BASE_URL 不可包含帳密")
  })

  it("does not include the API key in configuration errors", () => {
    delete process.env.RAGIC_FIELD_SYNC_KEY
    try {
      getRagicConfig()
      throw new Error("expected getRagicConfig to throw")
    } catch (cause) {
      expect(cause).toBeInstanceOf(Error)
      const message = (cause as Error).message
      expect(message).toContain("RAGIC_FIELD_SYNC_KEY")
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
    tabFolder: "attendance",
    sheetIndex: "1",
    apiVersion: "2025-01-01",
    timeoutMs: 1000,
    freeRecordLimit: 1000,
    fields: {
      courseName: "1",
      courseId: "2",
      sessionId: "3",
      sessionStatus: "4",
      studentId: "5",
      studentCode: "6",
      studentName: "7",
      sessionDate: "8",
      status: "9",
      attendedAt: "10",
      isManual: "11",
      externalKey: "12",
      lastSyncedAt: "13"
    }
  }

  function snapshot(overrides: Partial<RagicAttendanceSnapshot> = {}): RagicAttendanceSnapshot {
    return {
      courseName: "數位光學",
      courseId: "course-1",
      sessionId: "session-1",
      sessionStatus: "closed",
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

    expect(values["8"]).toBe("2026-09-15")
    expect(values["4"]).toBe("closed")
    expect(values["9"]).toBe("缺席")
    expect(values["10"]).toBe("")
    expect(values["13"]).toBe("2026-09-15 00:31:00")
  })

  it("keeps the actual attendedAt for late check-ins and clears it for leave", () => {
    const lateValues = toRagicFieldValues(snapshot({ status: "late" }), config)
    const leaveValues = toRagicFieldValues(snapshot({ status: "leave" }), config)

    expect(lateValues["9"]).toBe("遲到")
    expect(lateValues["10"]).toBe("2026-09-15 00:30:00")
    expect(leaveValues["9"]).toBe("請假")
    expect(leaveValues["10"]).toBe("")
  })
})

describe("Ragic capacity cache", () => {
  const capacityPayload = (ids: number[]) =>
    new Response(
      JSON.stringify(Object.fromEntries(ids.map((id) => [String(id), { _ragicId: id }]))),
      { status: 200 }
    )

  it("reuses the cached capacity until it is invalidated", async () => {
    resetRagicCapacityCache()
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(capacityPayload([1, 2, 3]))
      .mockResolvedValueOnce(capacityPayload([4]))
    vi.stubGlobal("fetch", fetchMock)

    const first = await getRagicCapacity()
    const cached = await getRagicCapacity()

    expect(first.count).toBe(3)
    expect(cached).toEqual(first)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    resetRagicCapacityCache()
    const refreshed = await getRagicCapacity()

    expect(refreshed.count).toBe(1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("bypasses the cache when force is set", async () => {
    resetRagicCapacityCache()
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(capacityPayload([1, 2]))
      .mockResolvedValueOnce(capacityPayload([1, 2, 3, 4]))
    vi.stubGlobal("fetch", fetchMock)

    await getRagicCapacity()
    const forced = await getRagicCapacity({ force: true })

    expect(forced.count).toBe(4)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    resetRagicCapacityCache()
  })
})
