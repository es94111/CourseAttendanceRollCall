import { afterEach, describe, expect, it, vi } from "vitest"
import {
  getTurnstileSiteKey,
  getTurnstileSiteKeySafe,
  isTurnstileEnabled,
  isTurnstileEnabledSafe,
  verifyTurnstileToken
} from "@/lib/turnstile"

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("Turnstile configuration", () => {
  it("is disabled when both keys are blank", () => {
    vi.stubEnv("TURNSTILE_SITE_KEY", "")
    vi.stubEnv("TURNSTILE_SECRET_KEY", "")

    expect(isTurnstileEnabled()).toBe(false)
    expect(getTurnstileSiteKey()).toBeNull()
  })

  it("fails closed when only one key is configured", () => {
    vi.stubEnv("TURNSTILE_SITE_KEY", "site-key")
    vi.stubEnv("TURNSTILE_SECRET_KEY", "")

    expect(() => isTurnstileEnabled()).toThrow(/configured together/)
  })

  it("returns clean not-configured results instead of throwing (A Low-3)", async () => {
    vi.stubEnv("TURNSTILE_SITE_KEY", "site-key")
    vi.stubEnv("TURNSTILE_SECRET_KEY", "")

    expect(isTurnstileEnabledSafe()).toBe(false)
    expect(getTurnstileSiteKeySafe()).toBeNull()
    await expect(verifyTurnstileToken("some-token")).resolves.toEqual({
      success: false,
      errorCodes: ["turnstile-not-configured"]
    })
  })

  it("rejects a missing response when enabled", async () => {
    vi.stubEnv("TURNSTILE_SITE_KEY", "site-key")
    vi.stubEnv("TURNSTILE_SECRET_KEY", "secret-key")

    await expect(verifyTurnstileToken(null)).resolves.toEqual({
      success: false,
      errorCodes: ["missing-input-response"]
    })
  })
})
