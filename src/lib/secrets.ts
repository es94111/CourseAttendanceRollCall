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

/**
 * 嘗試驗證一條伺服器端密鑰，失敗時回傳 null 而非拋錯。供內部 Bearer 端點
 * 使用：未設定／過短／佔位值的密鑰一律視為「尚未設定」，端點回 503 停用，
 * 而不是 401（短 token 等於弱 token，不該讓呼叫端以為只是授權失敗）。
 */
export function tryValidateSecret(
  name: string,
  value: string | undefined | null,
  minBytes = 32
): string | null {
  try {
    return validateSecret(name, value, minBytes)
  } catch {
    return null
  }
}

/**
 * 是否正在執行 `next build`（以 process.argv 判斷，不依賴 NEXT_PHASE 環境
 * 變數：該變數可由呼叫端任意覆寫，拿它決定是否跳過啟動檢查等於留一個
 * 可被關掉的安全開關）。建置期映像內本來就沒有執行期密鑰，啟動檢查
 * 必須在建置期跳過、執行期（`next start`／standalone server.js）執行。
 */
export function isNextBuildProcess(argv: string[] = process.argv): boolean {
  return argv.length >= 3 && /next(?:\.cjs|\.js)?$/.test(argv[1] ?? "") && argv[2] === "build"
}

/**
 * 啟動時驗證全部簽章密鑰（NEXTAUTH_SECRET、QR_SECRET）：缺失、過短或佔位值
 * 都直接拋錯拒絕啟動。由 src/instrumentation.ts 的 register() 在伺服器
 * 啟動時明確呼叫，不要只在 auth.ts 被 import 時順帶驗證——import 時序
 * 不保證在健康檢查之前，服務可能帶著佔位密鑰啟動並通過健康檢查。
 * 建置期（`next build`）跳過，見 isNextBuildProcess。
 */
export function assertStartupSecrets(): void {
  if (isNextBuildProcess()) return
  assertNextAuthSecret()
  validateSecret("QR_SECRET", process.env.QR_SECRET)
}
