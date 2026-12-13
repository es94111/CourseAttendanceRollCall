import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto"
import { validateSecret } from "@/lib/secrets"

// Turnstile 單次驗證紀錄（A-B1）：/login 表單驗證 token 後、/checkin
// widget 驗證 token 後，都只在伺服器端留下這筆短效、單次使用的紀錄，
// 再以簽名 cookie 把隨機 nonce 交給瀏覽器。Auth.js signIn callback
// 在 Google 回呼時驗證簽名、檢查效期，並以 deleteMany 原子作廢該筆
// 紀錄——沒有這筆紀錄的登入（直接打 /api/auth/signin/google、或
// /checkin 未經 widget 直接 signIn）一律拒絕。前端狀態、localStorage
// 或自行偽造的 cookie 都不能當作驗證通過的證據。
//
// 紀錄存在 Auth.js 本來就有的 VerificationToken 表（identifier 固定為
// "turnstile-verification"），不需新增 migration；只存 nonce 的 SHA-256，
// 不存 nonce 原文，DB 外洩也無法直接拿去登入。

export const TURNSTILE_VERIFICATION_COOKIE = "turnstile-verified"
export const TURNSTILE_VERIFICATION_IDENTIFIER = "turnstile-verification"
/** 驗證通過後、完成 Google 登入的寬限：5 分鐘，逾時須重新驗證。 */
export const TURNSTILE_VERIFICATION_TTL_MS = 5 * 60 * 1000

export type TurnstileVerificationClient = {
  verificationToken: {
    create: (args: {
      data: { identifier: string; token: string; expires: Date }
    }) => Promise<unknown>
    deleteMany: (args: {
      where: {
        identifier: string
        token?: string
        expires?: { gt: Date } | { lt: Date }
      }
    }) => Promise<{ count: number }>
  }
}

function signingSecret(): string {
  return validateSecret("NEXTAUTH_SECRET", process.env.NEXTAUTH_SECRET)
}

function nonceHash(nonce: string): string {
  return createHash("sha256").update(nonce).digest("hex")
}

function signProof(nonce: string, expiresAtMs: number): string {
  return createHmac("sha256", signingSecret()).update(`${nonce}.${expiresAtMs}`).digest("hex")
}

export function buildTurnstileVerificationProof(nonce: string, expiresAtMs: number): string {
  return `${nonce}.${expiresAtMs}.${signProof(nonce, expiresAtMs)}`
}

export function parseTurnstileVerificationProof(
  value: string | null | undefined,
  now = Date.now()
): { nonce: string; expiresAtMs: number } | null {
  if (!value) return null
  const parts = value.split(".")
  if (parts.length !== 3) return null
  const [nonce, expiresText, signature] = parts as [string, string, string]
  const expiresAtMs = Number(expiresText)
  if (!nonce || !Number.isInteger(expiresAtMs) || expiresAtMs <= now) return null
  let expected: string
  try {
    expected = signProof(nonce, expiresAtMs)
  } catch {
    return null
  }
  let actualBytes: Buffer
  let expectedBytes: Buffer
  try {
    actualBytes = Buffer.from(signature, "hex")
    expectedBytes = Buffer.from(expected, "hex")
  } catch {
    return null
  }
  if (actualBytes.length !== expectedBytes.length) return null
  if (!timingSafeEqual(actualBytes, expectedBytes)) return null
  return { nonce, expiresAtMs }
}

/**
 * 簽發一筆單次驗證紀錄並回傳要設給瀏覽器的簽名 cookie 值。
 * 呼叫端負責把 cookie 值寫進回應（route handler 用 NextResponse、
 * server action 用 next/headers 的 cookies()），並在驗證失敗時不要呼叫。
 */
export async function issueTurnstileVerification(
  client: TurnstileVerificationClient,
  now = Date.now()
): Promise<{ cookieValue: string; expiresAtMs: number }> {
  const nonce = randomUUID()
  const expiresAtMs = now + TURNSTILE_VERIFICATION_TTL_MS
  // 過期紀錄已無效（consume 要求 expires > now），順手清掉，best-effort。
  await purgeExpiredTurnstileVerifications(client, now).catch(() => undefined)
  await client.verificationToken.create({
    data: {
      identifier: TURNSTILE_VERIFICATION_IDENTIFIER,
      token: nonceHash(nonce),
      expires: new Date(expiresAtMs)
    }
  })
  return { cookieValue: buildTurnstileVerificationProof(nonce, expiresAtMs), expiresAtMs }
}

export async function purgeExpiredTurnstileVerifications(
  client: TurnstileVerificationClient,
  now = Date.now()
): Promise<void> {
  await client.verificationToken.deleteMany({
    where: {
      identifier: TURNSTILE_VERIFICATION_IDENTIFIER,
      expires: { lt: new Date(now) }
    }
  })
}

/**
 * 驗證並作廢一筆單次驗證紀錄：簽名、效期都對，且 DB 紀錄仍在、未過期，
 * 才回傳 true；deleteMany 只會刪到一筆，第二次用同一 cookie 值驗證
 * 時紀錄已不在，回傳 false（單次使用）。
 */
export async function consumeTurnstileVerification(
  cookieValue: string | null | undefined,
  client: TurnstileVerificationClient,
  now = Date.now()
): Promise<boolean> {
  const parsed = parseTurnstileVerificationProof(cookieValue, now)
  if (!parsed) return false
  const deleted = await client.verificationToken.deleteMany({
    where: {
      identifier: TURNSTILE_VERIFICATION_IDENTIFIER,
      token: nonceHash(parsed.nonce),
      expires: { gt: new Date(now) }
    }
  })
  return deleted.count > 0
}
