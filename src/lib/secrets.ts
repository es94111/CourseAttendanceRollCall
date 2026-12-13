// 密鑰佔位值檢查：.env.example 的佔位字串若被原樣抄進正式環境，等於公開密鑰。
// 任何伺服器端密鑰都不得是佔位值，也不得短於 32 bytes。

/** 佔位值特徵：出現在 .env.example 的範本字串，或常見的「請替換」寫法。 */
export const PLACEHOLDER_SECRET_PATTERNS = [
  "replace-with",
  "replace_with",
  "change-me",
  "change_me",
  "changeme",
  "invalid_placeholder",
  "your-secret",
  "your_secret",
  "placeholder",
  "example-secret",
  "password",
  "secret123"
] as const

export function isPlaceholderSecret(value: string): boolean {
  const lowered = value.toLowerCase()
  return PLACEHOLDER_SECRET_PATTERNS.some((pattern) => lowered.includes(pattern))
}

export function validateSecret(
  name: string,
  value: string | undefined | null,
  minBytes = 32
): string {
  const trimmed = value?.trim() ?? ""
  if (!trimmed) throw new Error(`${name} is required`)
  if (Buffer.byteLength(trimmed, "utf8") < minBytes) {
    throw new Error(`${name} must be at least ${minBytes} bytes`)
  }
  if (isPlaceholderSecret(trimmed)) {
    throw new Error(`${name} must not be a placeholder value from .env.example`)
  }
  return trimmed
}

/**
 * NEXTAUTH_SECRET 啟動檢查：缺失、過短或佔位值都直接拒絕啟動，不要讓服務
 * 帶著公開／可猜的簽章密鑰上線。測試環境沿用 tests/setup.ts 的測試密鑰
 *（非佔位值、長度足夠），可正常通過。
 */
export function assertNextAuthSecret(): string {
  return validateSecret("NEXTAUTH_SECRET", process.env.NEXTAUTH_SECRET)
}
