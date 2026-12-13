import { beforeEach, describe, expect, it, vi } from "vitest"

// POST /api/auth/turnstile-verify（A-B1）：伺服器端驗證 widget token，
// 通過才簽發單次驗證紀錄並以 HttpOnly 簽名 cookie 交給瀏覽器。
// GET 只回傳公開的 siteKey 與是否啟用。

const mocks = vi.hoisted(() => ({
  verifyTurnstileToken: vi.fn(),
  recordErrorEvent: vi.fn(async () => undefined),
  verificationTokenCreate: vi.fn(async () => ({})),
  verificationTokenDeleteMany: vi.fn(async () => ({ count: 0 }))
}))

vi.mock("@/lib/turnstile", () => ({
  isTurnstileEnabled: () =>
    Boolean(process.env.TURNSTILE_SITE_KEY && process.env.TURNSTILE_SECRET_KEY),
  getTurnstileSiteKey: () => process.env.TURNSTILE_SITE_KEY ?? null,
  verifyTurnstileToken: mocks.verifyTurnstileToken
}))
vi.mock("@/lib/auth", () => ({
  auth: vi.fn(async () => null),
  signIn: vi.fn(),
  signOut: vi.fn()
}))
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ origin: "http://localhost:3000" }))
}))
vi.mock("@/lib/error-events", () => ({ recordErrorEvent: mocks.recordErrorEvent }))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    verificationToken: {
      create: mocks.verificationTokenCreate,
      deleteMany: mocks.verificationTokenDeleteMany
    }
  }
}))

import { GET, POST } from "@/app/api/auth/turnstile-verify/route"

function postRequest(token: unknown) {
  return new Request("http://localhost:3000/api/auth/turnstile-verify", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "http://localhost:3000",
      host: "localhost:3000"
    },
    body: JSON.stringify({ token })
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.unstubAllEnvs()
  vi.stubEnv("TURNSTILE_SITE_KEY", "site-key")
  vi.stubEnv("TURNSTILE_SECRET_KEY", "secret-key")
  mocks.verifyTurnstileToken.mockResolvedValue({ success: true })
})

describe("GET /api/auth/turnstile-verify", () => {
  it("returns the public site key when Turnstile is enabled", async () => {
    const response = await GET()
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ enabled: true, siteKey: "site-key" })
  })

  it("returns enabled false without leaking a site key when Turnstile is not configured", async () => {
    vi.stubEnv("TURNSTILE_SITE_KEY", "")
    vi.stubEnv("TURNSTILE_SECRET_KEY", "")
    const response = await GET()
    await expect(response.json()).resolves.toEqual({ enabled: false, siteKey: null })
  })
})

describe("POST /api/auth/turnstile-verify", () => {
  it("issues a single-use record and sets a signed HttpOnly cookie on success", async () => {
    const response = await POST(postRequest("widget-token"))
    expect(response.status).toBe(200)
    const body = (await response.json()) as { verified: boolean; expiresAt: string }
    expect(body.verified).toBe(true)
    expect(mocks.verifyTurnstileToken).toHaveBeenCalledWith("widget-token", null)
    expect(mocks.verificationTokenCreate).toHaveBeenCalledTimes(1)
    const setCookie = response.headers.get("set-cookie") ?? ""
    expect(setCookie).toContain("turnstile-verified=")
    expect(setCookie).toMatch(/HttpOnly/i)
    expect(setCookie).toMatch(/Path=\/api\/auth/i)
  })

  it("does not issue a record when Cloudflare rejects the token", async () => {
    mocks.verifyTurnstileToken.mockResolvedValue({
      success: false,
      errorCodes: ["invalid-input-response"]
    })
    const response = await POST(postRequest("bad-token"))
    expect(response.status).toBe(400)
    expect(mocks.verificationTokenCreate).not.toHaveBeenCalled()
    expect(response.headers.get("set-cookie")).toBeNull()
  })

  it("fails closed when Turnstile is not configured", async () => {
    vi.stubEnv("TURNSTILE_SITE_KEY", "")
    vi.stubEnv("TURNSTILE_SECRET_KEY", "")
    const response = await POST(postRequest("widget-token"))
    expect(response.status).toBe(503)
    expect(mocks.verifyTurnstileToken).not.toHaveBeenCalled()
    expect(mocks.verificationTokenCreate).not.toHaveBeenCalled()
  })
})
