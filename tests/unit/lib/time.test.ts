import { describe, expect, it } from "vitest"
import { toTaipeiDate, toTaipeiDateTime, toTaipeiIso } from "@/lib/time"

describe("Taipei time formatting", () => {
  it("formats UTC timestamps as Asia/Taipei date time", () => {
    const value = new Date("2026-09-14T16:30:00.000Z")

    expect(toTaipeiDateTime(value)).toBe("2026-09-15 00:30:00")
    expect(toTaipeiDate(value)).toBe("2026-09-15")
    expect(toTaipeiIso(value)).toBe("2026-09-15T00:30:00+08:00")
  })

  it("keeps null values empty", () => {
    expect(toTaipeiDateTime(null)).toBeNull()
    expect(toTaipeiDate(undefined)).toBeNull()
    expect(toTaipeiIso(null)).toBeNull()
  })
})
