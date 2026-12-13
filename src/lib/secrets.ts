// 密鑰佔位值檢查：.env.example 的佔位字串若被原樣抄進正式環境，等於公開密鑰。
// 任何伺服器端密鑰都不得是佔位值，也不得短於 32 bytes。

import { parseKeyValueConnectionString } from "@/lib/db-url"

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

function shannonEntropyPerChar(value: string): number {
  const counts = new Map<string, number>()
  for (const character of value) counts.set(character, (counts.get(character) ?? 0) + 1)
  let entropy = 0
  for (const count of counts.values()) {
    const probability = count / value.length
    entropy -= probability * Math.log2(probability)
  }
  return entropy
}

/**
 * 常見序列（A Low-2）：數字／字母／鍵盤列的連續片段，長度再長也只有
 * 幾個字元的資訊量。"1234567890" 重複 5 次有 10 種字元、Shannon 熵
 * 3.3 位元，舊規則（重複單元 ≤8、熵 <3）攔不住。8 字元連續片段即判低熵。
 */
const SEQUENTIAL_RUNS = [
  "0123456789",
  "abcdefghijklmnopqrstuvwxyz",
  "qwertyuiop",
  "asdfghjkl",
  "zxcvbnm"
] as const

function hasSequentialRun(value: string): boolean {
  const lowered = value.toLowerCase()
  for (const run of SEQUENTIAL_RUNS) {
    for (let start = 0; start + 8 <= run.length; start += 1) {
      if (lowered.includes(run.slice(start, start + 8))) return true
    }
    const reversed = [...run].reverse().join("")
    for (let start = 0; start + 8 <= reversed.length; start += 1) {
      if (lowered.includes(reversed.slice(start, start + 8))) return true
    }
  }
  return false
}

/**
 * 低熵密鑰檢查（A L2／第五輪 A L1）：長度檢查攔不住 "a".repeat(48) 這類密鑰——
 * 長度夠，但實際熵只有一個字元。以下四種都算低熵：
 * - 不同字元少於 8 種；
 * - 由某個單元重複組成（單元長度不限，只要重複至少兩次即算：
 *   "a"*48、"ab"*24、"abcdefgh"*6、"abcdefghijklmnop"*3，以及
 *   17 字元以上單元的重複——例如 "a1b2c3d4e5f6g7h8i" 重複 3 次，
 *   不同字元 17 種、Shannon 熵約 4.1 位元，舊規則「單元 ≤16」攔不住，
 *   但實際資訊量只有 17 字元；隨機密鑰不會是某個單元的精確重複，
 *   不受影響）。前綴偏移也算：重複單元前多一個或幾個字元
 *   （"X" + "s3cr3t-k3y-2026!".repeat(3)）仍是同一單元的重複，
 *   只要週期尾巴佔全長至少一半即判定（見 hasRepeatedUnit）；
 * - 含有 8 字元以上的常見數字／字母／鍵盤序列片段；
 * - 字元分佈極度偏態，每字元 Shannon 熵低於 3 位元。
 * 隨機產生的 base64／hex／字母數字密鑰（每字元熵約 4–6 位元）不受影響。
 */
export function isLowEntropySecret(value: string): boolean {
  if (new Set(value).size < 8) return true
  // 由某個單元重複組成（A L1）：舊檢查只認「從第 0 字元起」的重複單元，
  // 前綴一個字元（"X" + "s3cr3t-k3y-2026!".repeat(3)）即可繞過。改為
  // 檢查任意偏移處開始的週期尾巴：從偏移 o 起的整段尾巴是某個單元的重複，
  // 且尾巴至少佔全長一半（隨機密鑰尾端偶爾出現 "=="、"aaa" 這類短重複
  // 不算；半數以上被單一單元佔據才算低熵）。偏移 0 即為原本的整串檢查。
  if (hasRepeatedUnit(value)) return true
  if (hasSequentialRun(value)) return true
  return shannonEntropyPerChar(value) < 3
}

/**
 * 是否存在一個單元 u，使從某個偏移 o 開始的尾巴（至少佔全長一半、
 * 至少兩個完整單元）完全由 u 的重複組成。隨機密鑰的尾巴不會是精確
 * 週期，不受影響；base64  padding 的 "==" 只有兩個字元，不到一半，
 * 也不受影響。
 */
function hasRepeatedUnit(value: string): boolean {
  const length = value.length
  for (let unitLength = 1; unitLength <= Math.floor(length / 2); unitLength += 1) {
    for (let offset = 0; offset + 2 * unitLength <= length; offset += 1) {
      const tailLength = length - offset
      if (tailLength * 2 < length) break
      const unit = value.slice(offset, offset + unitLength)
      const tail = value.slice(offset)
      if (unit.repeat(Math.ceil(tailLength / unitLength)).slice(0, tailLength) === tail) {
        return true
      }
    }
  }
  return false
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
  if (isLowEntropySecret(trimmed)) {
    throw new Error(`${name} must not be a low-entropy value such as a repeated character`)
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
/**
 * 資料庫憑證檢查（D #2）：POSTGRES_PASSWORD 與 DATABASE_URL 的密碼段
 * 若是佔位值或字面 "password"，等於公開密碼。長度不在這裡檢查（部署
 * 方自行決定密碼強度），只擋「公開字串當密碼」這一種明確錯誤。
 * 未設定時跳過（本機開發可能用信任連線）。
 * 非 URL 字串 fail-closed（D Low-1）：鍵值格式（host=... password=...）
 * 解析 password= 檢查；既非 URL 也非鍵值格式時直接拒絕啟動，不要
 * 靜默放行讓佔位密碼躲過檢查。
 */
export function assertDatabaseCredentials(): void {
  const postgresPassword = process.env.POSTGRES_PASSWORD?.trim() ?? ""
  if (postgresPassword && isPlaceholderSecret(postgresPassword)) {
    throw new Error("POSTGRES_PASSWORD must not be a placeholder value from .env.example")
  }
  const databaseUrl = process.env.DATABASE_URL?.trim() ?? ""
  if (databaseUrl) {
    let password: string | null = null
    try {
      password = new URL(databaseUrl).password
        ? decodeURIComponent(new URL(databaseUrl).password)
        : null
    } catch {
      const kv = parseKeyValueConnectionString(databaseUrl)
      if (!kv) {
        throw new Error("DATABASE_URL 不是有效網址或鍵值格式")
      }
      password = kv.password ?? null
    }
    if (password && isPlaceholderSecret(password)) {
      throw new Error("DATABASE_URL password must not be a placeholder value from .env.example")
    }
  }
}

export function assertStartupSecrets(): void {
  if (isNextBuildProcess()) return
  assertNextAuthSecret()
  validateSecret("QR_SECRET", process.env.QR_SECRET)
  assertDatabaseCredentials()
}
