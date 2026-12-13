import { beforeEach, describe, expect, it, vi } from "vitest"

// GET /api/auth/[...nextauth]（A L1）：Google 回呼走 GET，未設定
// Turnstile 時必須在 GET 就擋下，不能只擋 POST。

const mocks = vi.hoisted(() => ({
  handlersGet: vi.fn(async () => new Response("ok")),
  handlersPost: vi.fn(async () => new Response("ok")),
  checkConnectionAccess: vi.fn(async () => ({ allowed: true, identity: {} }))
}))

vi.mock("@/lib/auth", () => ({
  handlers: { GET: mocks.handlersGet, POST: mocks.handlersPost },
  auth: vi.fn(async () => null),
  signIn: vi.fn(),
  signOut: vi.fn()
}))
vi.mock("@/lib/connection-access", () => ({
  checkConnectionAccess: mocks.checkConnectionAccess
}))
vi.mock("@/lib/turnstile", () => ({
  isTurnstileRequired: () =>
    process.env.NODE_ENV === "production" &&
    !(process.env.TURNSTILE_SITE_KEY && process.env.TURNSTILE_SECRET_KEY)
}))

import { GET, POST } from "@/app/api/auth/[...nextauth]/route"

beforeEach(() => {
  vi.clearAllMocks()
  vi.unstubAllEnvs()
})

describe("GET /api/auth/[...nextauth] turnstile fail-closed (A L1)", () => {
  it("blocks the Google callback GET when Turnstile is not configured in production", async () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("TURNSTILE_SITE_KEY", "")
    vi.stubEnv("TURNSTILE_SECRET_KEY", "")
    const response = await GET(
      new Request("http://localhost:3000/api/auth/callback/google?code=x") as never
    )
    expect(response.status).toBe(503)
    expect(mocks.handlersGet).not.toHaveBeenCalled()
  })

  it("lets the Google callback GET through when Turnstile is configured", async () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("TURNSTILE_SITE_KEY", "site-key")
    vi.stubEnv("TURNSTILE_SECRET_KEY", "secret-key")
    const response = await GET(
      new Request("http://localhost:3000/api/auth/callback/google?code=x") as never
    )
    expect(response.status).toBe(200)
    expect(mocks.handlersGet).toHaveBeenCalled()
  })

  it("does not block the session GET when Turnstile is not configured", async () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("TURNSTILE_SITE_KEY", "")
    vi.stubEnv("TURNSTILE_SECRET_KEY", "")
    const response = await GET(new Request("http://localhost:3000/api/auth/session") as never)
    expect(response.status).toBe(200)
    expect(mocks.handlersGet).toHaveBeenCalled()
  })

  it("still blocks the sign-in POST when Turnstile is not configured", async () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("TURNSTILE_SITE_KEY", "")
    vi.stubEnv("TURNSTILE_SECRET_KEY", "")
    const response = await POST(
      new Request("http://localhost:3000/api/auth/signin/google", { method: "POST" }) as never
    )
    expect(response.status).toBe(503)
    expect(mocks.handlersPost).not.toHaveBeenCalled()
  })
})
