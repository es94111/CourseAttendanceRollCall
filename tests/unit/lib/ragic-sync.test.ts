import { describe, expect, it } from "vitest"
import { isFinalizableSessionStatus, ragicExternalKey } from "@/lib/ragic-sync"

describe("Ragic sync session guards", () => {
  it("finalizes terminal closed, expired, or voided sessions", () => {
    expect(isFinalizableSessionStatus("active")).toBe(false)
    expect(isFinalizableSessionStatus("voided")).toBe(true)
    expect(isFinalizableSessionStatus("closed")).toBe(true)
    expect(isFinalizableSessionStatus("expired")).toBe(true)
  })

  it("uses session ID and student ID as the external key", () => {
    expect(ragicExternalKey("session-123", "student-456")).toBe("session-123:student-456")
  })
})
