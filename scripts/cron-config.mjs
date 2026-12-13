// 排程腳本共用設定（scripts/ragic-sync-cron.mjs、scripts/log-retention-cron.mjs
// 共用）：佔位密鑰特徵、本機回環判定、主機白名單。
//
// 佔位值特徵是單一來源（A L3）：與 src/lib/secrets.ts 的
// PLACEHOLDER_SECRET_PATTERNS 同步，tests/unit/lib/placeholder-patterns-sync.test.ts
// 鎖定兩邊一致；不要在各腳本手動複製一份清單，否則改一處漏一處。
// 腳本是獨立的 .mjs（由 node 直接執行，不經 Next／tsc），所以這份共用
// 模組也是純 .mjs，兩腳本以相對路徑 import；Docker web 映像複製腳本時
// 要一併複製本檔（見 docker/Dockerfile）。

// 與 src/lib/secrets.ts 的 PLACEHOLDER_SECRET_PATTERNS 同步。
export const PLACEHOLDER_TOKEN_PATTERNS = [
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
]

export function isPlaceholderToken(value) {
  const lowered = value.toLowerCase()
  return PLACEHOLDER_TOKEN_PATTERNS.some((pattern) => lowered.includes(pattern))
}

// 低熵檢查（與 src/lib/secrets.ts 的 isLowEntropySecret 同規則）：
// 不同字元少於 8 種、由某個單元重複組成（單元長度不限，至少重複兩次，
// 前綴偏移也算——重複單元前多幾個字元仍是同一單元的重複，只要週期尾巴
// 佔全長至少一半即判定）、含有 8 字元以上的常見數字／字母／鍵盤序列片段、
// 或每字元 Shannon 熵低於 3 位元，都算低熵。"a".repeat(48) 長度夠，但熵只有一個字元。
const SEQUENTIAL_RUNS = [
  "0123456789",
  "abcdefghijklmnopqrstuvwxyz",
  "qwertyuiop",
  "asdfghjkl",
  "zxcvbnm"
]

function hasSequentialRun(value) {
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

export function isLowEntropyToken(value) {
  if (new Set(value).size < 8) return true
  // 由某個單元重複組成（與 src/lib/secrets.ts 的 hasRepeatedUnit 同規則）：
  // 舊檢查只認「從第 0 字元起」的重複單元，前綴一個字元即可繞過。
  // 改為檢查任意偏移處開始的週期尾巴，尾巴至少佔全長一半、至少兩個
  // 完整單元才算；隨機密鑰與 base64 padding 的短重複不受影響。
  if (hasRepeatedUnit(value)) return true
  if (hasSequentialRun(value)) return true
  const counts = new Map()
  for (const character of value) counts.set(character, (counts.get(character) ?? 0) + 1)
  let entropy = 0
  for (const count of counts.values()) {
    const probability = count / value.length
    entropy -= probability * Math.log2(probability)
  }
  return entropy < 3
}

function hasRepeatedUnit(value) {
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

/** 排程 token 檢查：至少 32 字元、不得是佔位值、不得是低熵值。 */
export function isValidCronToken(value) {
  if (Buffer.byteLength(value) < 32) return false
  return !isPlaceholderToken(value) && !isLowEntropyToken(value)
}

// URL hostname 不含括號：http://[::1]:3000 的 hostname 是 "::1"。
export const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "::1", "[::1]"]

export function isLoopbackHost(hostname) {
  return LOOPBACK_HOSTS.includes(hostname.toLowerCase())
}

function effectivePort(url) {
  if (url.port) return url.port
  if (url.protocol === "https:") return "443"
  if (url.protocol === "http:") return "80"
  return ""
}

// 主機白名單（B Low-2）：比對 origin（協定＋主機＋埠號），不只 hostname。
// 同一主機不同埠號（例如攻擊者在本機另起服務）不得放行。本機回環之間
//（localhost 與 127.0.0.1／::1）視為同一主機，但協定與埠號仍須一致。
// 未設定 NEXTAUTH_URL／AUTH_URL 時 fail-closed（B Low-1）：舊行為是
// 不檢查來源，環境變數被竄改時 token 可被送到任意主機。未設定時只允許
// 開發預設來源 http://localhost:3000（回環主機＋http＋3000 埠，
// 回環主機之間視為同一主機）：之前只檢查「主機是回環」，放行了
// 任意埠號與 https 回環，排程 token 可能被送到本機其他服務。
// 正式環境必須設定 NEXTAUTH_URL 才能打遠端內部端點。
export function isAllowedCronHost(url) {
  const expectedRaw = (process.env.NEXTAUTH_URL ?? process.env.AUTH_URL ?? "").trim()
  if (!expectedRaw)
    return url.protocol === "http:" && isLoopbackHost(url.hostname) && effectivePort(url) === "3000"
  let expected
  try {
    expected = new URL(expectedRaw)
  } catch {
    // NEXTAUTH_URL 已設定但無效時 fail-closed（B Low-1）：不要當作未設定而放行。
    return false
  }
  if (
    url.protocol === expected.protocol &&
    url.hostname === expected.hostname &&
    effectivePort(url) === effectivePort(expected)
  ) {
    return true
  }
  return (
    isLoopbackHost(url.hostname) &&
    isLoopbackHost(expected.hostname) &&
    url.protocol === expected.protocol &&
    effectivePort(url) === effectivePort(expected)
  )
}

/** 只有本機回環才允許 HTTP（B Low-5：URL hostname 的 ::1 不含括號）。 */
export function isLocalHttpUrl(url) {
  return url.protocol === "http:" && isLoopbackHost(url.hostname)
}

// 排程目標路徑（B Low 觀察）：主機白名單只比對 origin，不管路徑——同一主機的
// 其他路徑也會收到 Bearer token。把路徑釘在預期內部端點（log-retention
// 是 /api/internal/log-retention，ragic worker 是 /api/internal/ragic/worker），
// token 只送去該端點；路徑不符即視為設定錯誤，腳本拒絕執行。
export function isExpectedCronPath(url, expectedPath) {
  return url.pathname === expectedPath
}
