import { beforeEach, describe, expect, it } from "vitest"
import { checkRateLimit, resetRateLimits } from "@/lib/rate-limit"

describe("checkRateLimit", () => {
  beforeEach(() => {
    resetRateLimits()
  })

  it("allows attempts up to the limit within the window", () => {
    const options = { limit: 3, windowMs: 60_000 }
    expect(checkRateLimit("user-a", options, 1_000).allowed).toBe(true)
    expect(checkRateLimit("user-a", options, 2_000).allowed).toBe(true)
    const third = checkRateLimit("user-a", options, 3_000)
    expect(third.allowed).toBe(true)
    expect(third.remaining).toBe(0)
  })

  it("blocks attempts beyond the limit and reports a retry delay", () => {
    const options = { limit: 2, windowMs: 60_000 }
    checkRateLimit("user-a", options, 0)
    checkRateLimit("user-a", options, 1_000)
    const blocked = checkRateLimit("user-a", options, 2_000)
    expect(blocked.allowed).toBe(false)
    expect(blocked.remaining).toBe(0)
    expect(blocked.retryAfterSeconds).toBe(58)
  })

  it("tracks keys independently", () => {
    const options = { limit: 1, windowMs: 60_000 }
    expect(checkRateLimit("user-a", options, 0).allowed).toBe(true)
    expect(checkRateLimit("user-a", options, 1_000).allowed).toBe(false)
    expect(checkRateLimit("user-b", options, 1_000).allowed).toBe(true)
  })

  it("resets the count after the window expires", () => {
    const options = { limit: 1, windowMs: 10_000 }
    expect(checkRateLimit("user-a", options, 0).allowed).toBe(true)
    expect(checkRateLimit("user-a", options, 5_000).allowed).toBe(false)
    expect(checkRateLimit("user-a", options, 10_000).allowed).toBe(true)
  })
})
