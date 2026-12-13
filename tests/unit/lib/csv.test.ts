import { describe, expect, it } from "vitest"
import { attendanceMatrixToCsv, sanitizeCsvCell } from "@/lib/csv"

const student1 = { id: "student-1", name: "王小明", studentCode: "B11234567" }
const student2 = { id: "student-2", name: "遲到生", studentCode: "B11234568" }
const student3 = { id: "student-3", name: "缺席生", studentCode: "B11234569" }

const session1 = { id: "session-1", createdAt: new Date("2026-05-18T16:00:00.000Z") }
const session2 = { id: "session-2", createdAt: new Date("2026-05-19T16:00:00.000Z") }

function records(
  entries: Array<[string, { status: string; attendedAt?: Date | null }]>
): Map<string, { status: string; attendedAt?: Date | null }> {
  return new Map(entries)
}

describe("attendanceMatrixToCsv", () => {
  it("builds a student-by-date matrix with status and Taipei check-in time", () => {
    const csv = attendanceMatrixToCsv(
      [student1, student2, student3],
      [session1, session2],
      records([
        [
          "student-1:session-1",
          { status: "on_time", attendedAt: new Date("2026-05-19T00:00:00.000Z") }
        ],
        [
          "student-2:session-1",
          { status: "late", attendedAt: new Date("2026-05-19T00:30:00.000Z") }
        ],
        ["student-3:session-1", { status: "leave", attendedAt: null }],
        [
          "student-1:session-2",
          { status: "late", attendedAt: new Date("2026-05-20T01:00:00.000Z") }
        ]
      ])
    )
    const lines = csv.trimEnd().split("\n")

    expect(lines[0]).toBe("學生姓名,學號,2026-05-19,2026-05-20")
    expect(lines[1]).toBe("王小明,B11234567,on_time 08:00,late 09:00")
    expect(lines[2]).toBe("遲到生,B11234568,late 08:30,absent")
    // 請假只寫狀態碼（不帶時間）；沒有紀錄的格子寫 absent。
    expect(lines[3]).toBe("缺席生,B11234569,leave,absent")
  })

  it("disambiguates two sessions on the same day with start times", () => {
    const csv = attendanceMatrixToCsv(
      [student1],
      [
        { id: "session-1", createdAt: new Date("2026-05-18T16:00:00.000Z") },
        { id: "session-2", createdAt: new Date("2026-05-19T00:00:00.000Z") }
      ],
      records([["student-1:session-1", { status: "on_time", attendedAt: new Date() }]])
    )
    const lines = csv.trimEnd().split("\n")

    expect(lines[0]).toBe("學生姓名,學號,2026-05-19 00:00,2026-05-19 08:00")
    const headers = lines[0].split(",")
    expect(new Set(headers).size).toBe(headers.length)
  })

  it("disambiguates two sessions created in the same minute on the same day", () => {
    const csv = attendanceMatrixToCsv(
      [student1],
      [
        { id: "session-1", createdAt: new Date("2026-05-18T16:00:10.000Z") },
        { id: "session-2", createdAt: new Date("2026-05-18T16:00:45.000Z") }
      ],
      records([])
    )
    const lines = csv.trimEnd().split("\n")

    // 同一天、同一分鐘：標題升級為秒數區分。
    expect(lines[0]).toBe("學生姓名,學號,2026-05-19 00:00:10,2026-05-19 00:00:45")
    const headers = lines[0].split(",")
    expect(new Set(headers).size).toBe(headers.length)
  })

  it("disambiguates sessions created in the same second with a sequence suffix", () => {
    const csv = attendanceMatrixToCsv(
      [student1],
      [
        { id: "session-1", createdAt: new Date("2026-05-18T16:00:10.000Z") },
        { id: "session-2", createdAt: new Date("2026-05-18T16:00:10.000Z") },
        { id: "session-3", createdAt: new Date("2026-05-18T16:00:10.000Z") }
      ],
      records([])
    )
    const lines = csv.trimEnd().split("\n")

    // 秒數也相同：第二、三個場次加序號後綴。
    expect(lines[0]).toBe(
      "學生姓名,學號,2026-05-19 00:00:10,2026-05-19 00:00:10 #2,2026-05-19 00:00:10 #3"
    )
    const headers = lines[0].split(",")
    expect(new Set(headers).size).toBe(headers.length)
  })

  it("escapes cells starting with formula-trigger characters to defuse CSV injection", () => {
    const csv = attendanceMatrixToCsv(
      [{ id: "student-1", name: "@evil", studentCode: "+B11234567" }],
      [session1],
      records([])
    )

    expect(csv).toContain("'@evil")
    expect(csv).toContain("'+B11234567")
  })
})

describe("sanitizeCsvCell", () => {
  it.each([
    ["=SUM(A1)", "'=SUM(A1)"],
    ["+1+1", "'+1+1"],
    ["-2+2", "'-2+2"],
    ["@import", "'@import"],
    ["\tHi", "'\tHi"],
    ["\rHi", "'\rHi"]
  ])("escapes leading %s", (input, expected) => {
    expect(sanitizeCsvCell(input)).toBe(expected)
  })

  it("leaves safe content unchanged", () => {
    expect(sanitizeCsvCell("王小明")).toBe("王小明")
    expect(sanitizeCsvCell("B11234567")).toBe("B11234567")
    expect(sanitizeCsvCell("")).toBe("")
    expect(sanitizeCsvCell(null)).toBe("")
    expect(sanitizeCsvCell(undefined)).toBe("")
  })
})
