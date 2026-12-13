import { createHmac, timingSafeEqual } from "node:crypto"
import { validateSecret } from "@/lib/secrets"

const DEFAULT_QR_CODE_VALIDITY_SECONDS = 15
/** QR token 有效秒數上限：場次設定與 token 簽發共用，超過即拒絕。 */
export const MAX_QR_CODE_VALIDITY_SECONDS = 60
/** 寬限秒數上限：超過即拒絕。 */
export const MAX_GRACE_PERIOD_SECONDS = 120

function slotMs(qrCodeValiditySeconds = DEFAULT_QR_CODE_VALIDITY_SECONDS) {
  return qrCodeValiditySeconds * 1000
}

function secret() {
  // 佔位值（.env.example 的 replace-with-...）長度足夠，長度檢查攔不住，
  // 必須同時拒絕佔位值，否則等於用公開密鑰簽 QR token。
  return validateSecret("QR_SECRET", process.env.QR_SECRET)
}

function sign(payload: string) {
  return createHmac("sha256", secret()).update(payload).digest("hex")
}

export function currentSlot(
  now = Date.now(),
  qrCodeValiditySeconds = DEFAULT_QR_CODE_VALIDITY_SECONDS
) {
  return Math.floor(now / slotMs(qrCodeValiditySeconds))
}

export function generateToken(
  sessionId: string,
  now = Date.now(),
  qrCodeValiditySeconds = DEFAULT_QR_CODE_VALIDITY_SECONDS
) {
  // 舊場次可能存有超過新上限的設定：簽發時收斂到上限（fail-closed），
  // 不讓長效 token 繼續產生；verifyToken 仍拒絕 payload 帶超大值的舊 token。
  const effectiveValiditySeconds = Math.max(
    1,
    Math.min(MAX_QR_CODE_VALIDITY_SECONDS, Math.trunc(qrCodeValiditySeconds))
  )
  const payload = `${sessionId}:${Math.floor(now)}:${effectiveValiditySeconds}`
  return Buffer.from(`${payload}.${sign(payload)}`, "utf8").toString("base64url")
}

export function verifyToken(
  token: string,
  gracePeriodSeconds: number,
  now = Date.now(),
  qrCodeValiditySeconds = DEFAULT_QR_CODE_VALIDITY_SECONDS
) {
  try {
    if (!token || token.length > 1024) return { valid: false as const }
    const decoded = Buffer.from(token, "base64url").toString("utf8")
    if (Buffer.byteLength(decoded, "utf8") > 768) return { valid: false as const }
    const tokenParts = decoded.split(".")
    if (tokenParts.length !== 2) return { valid: false as const }
    const [payload, signature] = tokenParts
    if (!payload || !signature) return { valid: false as const }

    const parts = payload.split(":")
    const [sessionId, timeText] = parts
    const timeValue = Number(timeText)
    const payloadValiditySeconds = Number(parts[2])
    if (!sessionId || !Number.isInteger(timeValue)) return { valid: false as const }

    const expected = sign(payload)
    const expectedBytes = Buffer.from(expected, "hex")
    const actualBytes = Buffer.from(signature, "hex")
    if (
      expectedBytes.length !== actualBytes.length ||
      !timingSafeEqual(expectedBytes, actualBytes)
    ) {
      return { valid: false as const }
    }

    const isIssuedAtPayload = parts.length >= 3 && Number.isInteger(payloadValiditySeconds)
    // 簽發時載入的 qrCodeValiditySeconds 不可超過上限：舊 token 若帶超大值，
    // 視為偽造／過期設定，直接拒絕，不讓攻擊者用長效 token 繞過上限收緊。
    if (
      isIssuedAtPayload &&
      (payloadValiditySeconds < 1 || payloadValiditySeconds > MAX_QR_CODE_VALIDITY_SECONDS)
    ) {
      return { valid: false as const, sessionId }
    }
    if (
      !Number.isInteger(gracePeriodSeconds) ||
      gracePeriodSeconds < 0 ||
      gracePeriodSeconds > MAX_GRACE_PERIOD_SECONDS
    ) {
      return { valid: false as const, sessionId }
    }
    const issuedAt = isIssuedAtPayload ? timeValue : timeValue * slotMs(qrCodeValiditySeconds)
    if (issuedAt > now + 30_000) return { valid: false as const, sessionId }
    // 過期以 token 簽發時載明的有效秒數為準（已驗證 ≤ 上限），不是場次當下
    // 的設定：舊場次若仍存 300 秒設定，不能讓新 token 跟著活 300 秒。
    // 無 payload 的舊格式 token 才退回場次設定，同樣收斂到上限。
    const effectiveValiditySeconds = isIssuedAtPayload
      ? payloadValiditySeconds
      : Math.min(qrCodeValiditySeconds, MAX_QR_CODE_VALIDITY_SECONDS)
    const expiresAt =
      issuedAt + slotMs(effectiveValiditySeconds) + gracePeriodSeconds * 1000
    if (now > expiresAt) return { valid: false as const, sessionId }

    return {
      valid: true as const,
      sessionId,
      slot: currentSlot(issuedAt, qrCodeValiditySeconds),
      issuedAt: new Date(issuedAt),
      expiresAt: new Date(expiresAt)
    }
  } catch {
    return { valid: false as const }
  }
}
