import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto"
import { logger } from "@/lib/logger"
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
/** widget token 認領紀錄的 identifier：同一 widget token 只可認領一次（A Low-1）。 */
export const TURNSTILE_WIDGET_TOKEN_IDENTIFIER = "turnstile-widget-token"
/** widget token 認領紀錄的有效期：Cloudflare token 本身約 5 分鐘有效，逾期即無效。 */
export const TURNSTILE_WIDGET_TOKEN_TTL_MS = 5 * 60 * 1000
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
  // 清理失敗不再靜默吞掉（A L2）：記一筆警告日誌，否則過期紀錄無聲堆積
  // 沒人會發現；簽發本身不受清理失敗影響。
  await purgeExpiredTurnstileVerifications(client, now).catch((cause) => {
    logger.warn("turnstile_expired_cleanup_failed", {
      error: cause instanceof Error ? cause.message : String(cause)
    })
  })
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
): Promise<{ verificationDeleted: number; widgetTokenDeleted: number }> {
  // 驗證紀錄與 widget token 認領紀錄都要清（A Low-4）：兩者都存在
  // 同一張 VerificationToken 表，過期未用的列不會自己消失。
  // 回傳清理筆數（A L2）：呼叫端放進摘要／日誌，清理失敗由呼叫端記警告，
  // 不要在這裡靜默吞掉。
  const verification = await client.verificationToken.deleteMany({
    where: {
      identifier: TURNSTILE_VERIFICATION_IDENTIFIER,
      expires: { lt: new Date(now) }
    }
  })
  const widgetToken = await client.verificationToken.deleteMany({
    where: {
      identifier: TURNSTILE_WIDGET_TOKEN_IDENTIFIER,
      expires: { lt: new Date(now) }
    }
  })
  return { verificationDeleted: verification.count, widgetTokenDeleted: widgetToken.count }
}

/**
 * 認領一個 Turnstile widget token（A Low-1）：同一 widget token 並行重放
 * 時，Cloudflare siteverify 可能在標記已用前兩次都回 success，讓攻擊者
 * 用一次真人驗證鑄出多筆單次驗證紀錄。認領以 token 的 SHA-256 指紋寫入
 * VerificationToken 表（identifier 固定為 "turnstile-widget-token"，不存
 * token 原文），主鍵／唯一約束保證同一 token 只有第一筆認領成功；並行
 * 重放的第二筆因 P2002 衝突回傳 false，呼叫端拒絕該次驗證。
 * 認領在向 Cloudflare 驗證之前做：先搶到認領權者才有資格驗證，後到者
 * 連 siteverify 都不打。認領成功但 Cloudflare 驗證失敗時，該 token 已
 * 作廢——前端本來就會重建 widget 拿新 token，不影響重試。
 */
export async function claimTurnstileWidgetToken(
  token: string,
  client: TurnstileVerificationClient,
  now = Date.now()
): Promise<boolean> {
  // 過期認領紀錄順手清掉，best-effort（A Low-4 的另一半：每日排程是主力）。
  // 清理失敗記警告（A L2），不要靜默吞掉。
  await purgeExpiredTurnstileVerifications(client, now).catch((cause) => {
    logger.warn("turnstile_expired_cleanup_failed", {
      error: cause instanceof Error ? cause.message : String(cause)
    })
  })
  const tokenHash = createHash("sha256").update(token).digest("hex")
  try {
    await client.verificationToken.create({
      data: {
        identifier: TURNSTILE_WIDGET_TOKEN_IDENTIFIER,
        token: tokenHash,
        expires: new Date(now + TURNSTILE_WIDGET_TOKEN_TTL_MS)
      }
    })
    return true
  } catch (cause) {
    const code =
      cause && typeof cause === "object" && "code" in cause
        ? (cause as { code?: unknown }).code
        : null
    if (code === "P2002") return false
    throw cause
  }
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

/**
 * 登出時作廢未用的單次驗證紀錄（C3）：登入後 cookie 通常已被 consume
 * 作廢，但使用者「驗證完還沒登入就登出／換人用同一台瀏覽器」時，
 * 紀錄仍在效期內；只清 cookie 不刪紀錄，同一瀏覽器的下一個使用者
 * 仍可用該筆紀錄登入。簽名不對、已過期或紀錄已不在時回傳 false，
 * 呼叫端 best-effort 即可，不影響登出本身。
 */
export async function revokeTurnstileVerification(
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
