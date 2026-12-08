import { beforeEach, describe, expect, it } from "vitest"
import { checkRateLimit, createRateLimiter, resetRateLimits } from "@/lib/rate-limit"

describe("createRateLimiter", () => {
  beforeEach(() => {
    resetRateLimits()
  })

  it("keeps each limiter's keys and capacity isolated", () => {
    const options = { limit: 1, windowMs: 60_000 }
    const flooded = createRateLimiter(3)
    for (let i = 0; i < 3; i++) {
      expect(flooded.check(`source-${i}`, options, 0).allowed).toBe(true)
    }
    // 這個限流器的 key 表已滿：新 key fail-closed。
    expect(flooded.check("source-new", options, 1_000).allowed).toBe(false)

    // 其他限流器（含點名用的預設限流器）不受影響：一張表被塞滿不會連帶擋下別的用途。
    expect(checkRateLimit("student-1", options, 1_000).allowed).toBe(true)
    expect(createRateLimiter(3).check("source-new", options, 1_000).allowed).toBe(true)
  })

  it("does not share counts for the same key across limiters", () => {
    const options = { limit: 1, windowMs: 60_000 }
    const first = createRateLimiter()
    const second = createRateLimiter()
    expect(first.check("same-key", options, 0).allowed).toBe(true)
    expect(first.check("same-key", options, 1_000).allowed).toBe(false)
    expect(second.check("same-key", options, 1_000).allowed).toBe(true)
  })
})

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

describe("RateLimiter.peek", () => {
  const options = { limit: 2, windowMs: 10_000 }

  it("reports whether a check would pass without spending the allowance", () => {
    const limiter = createRateLimiter()
    // 查詢再多次都不計入額度。
    for (let i = 0; i < 5; i++) expect(limiter.peek("key", options, 0)).toBe("allowed")
    expect(limiter.check("key", options, 0).allowed).toBe(true)
    expect(limiter.peek("key", options, 0)).toBe("allowed")
    expect(limiter.check("key", options, 0).allowed).toBe(true)
    expect(limiter.peek("key", options, 0)).toBe("limited")
    expect(limiter.check("key", options, 0).allowed).toBe(false)
    // 視窗過期後恢復。
    expect(limiter.peek("key", options, 10_000)).toBe("allowed")
  })

  it("distinguishes a full key table from a spent allowance", () => {
    const limiter = createRateLimiter(2)
    limiter.check("a", options, 0)
    limiter.check("b", options, 0)
    // 新的 key 沒有空位；已追蹤的 key 不受影響。
    expect(limiter.peek("c", options, 1_000)).toBe("full")
    expect(limiter.peek("a", options, 1_000)).toBe("allowed")
    // peek 不會把被拒絕的 key 寫進表裡。
    expect(limiter.check("c", options, 1_000).allowed).toBe(false)
    // 舊視窗過期後可回收空位。
    expect(limiter.peek("c", options, 40_000)).toBe("allowed")
  })
})
