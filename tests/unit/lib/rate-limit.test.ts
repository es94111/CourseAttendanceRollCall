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

  it("caps tracked keys: the 10,001st fresh key is rejected and not stored", () => {
    const options = { limit: 60, windowMs: 300_000 }
    for (let i = 0; i < 10_000; i++) {
      expect(checkRateLimit(`user-${i}`, options, 0).allowed).toBe(true)
    }
    // All 10,000 windows are still active, so cleanup cannot reclaim
    // anything: a brand-new key must fail closed instead of growing
    // the map past MAX_TRACKED_KEYS.
    const overflow = checkRateLimit("user-10000", options, 1_000)
    expect(overflow.allowed).toBe(false)
    expect(overflow.remaining).toBe(0)
    expect(overflow.retryAfterSeconds).toBe(300)
    // The rejected key was not stored: asking again is still overflow,
    // not a counted second attempt.
    expect(checkRateLimit("user-10000", options, 2_000).allowed).toBe(false)
    // Already-tracked keys are unaffected by the cap.
    expect(checkRateLimit("user-0", options, 2_000).allowed).toBe(true)
    // Once the tracked windows expire, cleanup reclaims them and new
    // keys are accepted again.
    expect(checkRateLimit("user-10000", options, 300_000).allowed).toBe(true)
  })

  it("resets the count after the window expires", () => {
    const options = { limit: 1, windowMs: 10_000 }
    expect(checkRateLimit("user-a", options, 0).allowed).toBe(true)
    expect(checkRateLimit("user-a", options, 5_000).allowed).toBe(false)
    expect(checkRateLimit("user-a", options, 10_000).allowed).toBe(true)
  })
})
