import winston from "winston"
import DailyRotateFile from "winston-daily-rotate-file"

// 日誌脫敏（L14）：檔案日誌是長期留存的副本，不得含可直接冒用的密鑰與完整個資。
// - 密鑰類欄位（token / secret / password / apiKey / authorization）一律 [redacted]
// - Email 只留網域（a***@school.edu）；IP 只留前段（203.0.113.xxx / IPv6 前 4 組）
// - User-Agent 截斷到 120 字元
// DB 內的稽核／錯誤紀錄仍保存完整值供管理員調查（需 DB 存取權），檔案副本才脫敏。
// 脫敏必須覆蓋「所有」字串欄位（含巢狀物件、陣列、Error 的 message／stack、
// 自由文字裡的 Bearer／Email／IP），不能只掃 message：錯誤物件與 spool 的
// 原始行（line）同樣可能帶入 Authorization 標頭或完整個資。
const SENSITIVE_KEY =
  /token|secret|password|passwd|api[-_]?key|authorization|sessiontoken|refresh|credential/i
const EMAIL_KEY = /email/i
// IP 類鍵名：ip、ipAddress、ip_address、clientIp、client_ip、sourceIp、remoteIp…
// 但 ipCountry／ipCountryName 是國家代碼，不是 IP，不遮蔽。
// 必須錨定在「單詞」上（D #4）：/ip/i 會誤傷 description、recipient、
// principal 等只是含有 ip 子字串的鍵。把鍵名按 camelCase／底線／
// 連字號切成單詞，只有某個單詞正好是 ip 或 ipaddress 時才算 IP 鍵。
const BEARER_PATTERN = /(Bearer\s+)[^\s"']+/gi
// Basic 認證與網址查詢參數裡的密鑰（D #5）：自由文字可能帶著
// "Authorization: Basic <base64>" 或 "?token=...&sessionToken=..."。
// 查詢參數改用「字尾比對」（D Low-2／Low-5）：只列舉精確參數名
// （token、sessionToken…）會漏掉 refresh_token、client_secret、
// ?code=、?session= 這類同義寫法。參數名以 token／secret／password／
// passwd／code／session／key／credential／auth／refresh 結尾即遮蔽；
// 要求結尾後緊接 "="，sessionId、tokenized 這類只是「含有」字尾的
// 參數名不會誤傷。
// 第五輪（D Low-3）：再補三種寫法——
// - 括號參數 user[token]=／data[password]=（字尾後可接 "]" 再 "="）；
// - fragment #token=（網址片段裡的密鑰一樣會進日誌）；
// - 裸參數 token=（不在 ?／& 後面，例如 Cookie 或自由文字 "token=abc"）；
// - JSON 形式 "token": "abc"。
// 裸參數與 JSON 不含 code：自由文字的 code=200、JSON 的 "code": "NOT_ENROLLED"
// 是錯誤代碼不是密鑰，遮掉會毀掉日誌可讀性；?code= 仍由查詢參數規則遮蔽。
const BASIC_PATTERN = /(Basic\s+)[^\s"']+/gi
const SECRET_SUFFIX = "(?:token|secret|password|passwd|code|session|key|credential|auth|refresh)"
// 裸參數與 JSON 不含單獨的 code（見下），但長於 code 本身的 code 類參數名
//（access_code、authorization_code、auth_code…）不是錯誤代碼，必須遮蔽
//（D-6R3）：`[...]+code` 要求 code 前至少有一個字元，單獨的 code 不命中，
// "code": "NOT_ENROLLED"／code=200 仍保留可讀性；postcode 另由 isPostcodeParam 排除。
// 裸參數補回 session（D-6R4）：`Cookie: session=aaa` 之前只遮 token，
// 與查詢／JSON 形式不一致；sessionId 等仍受「字尾後緊接 =」保護，不誤傷。
const LONG_CODE_SUFFIX = "[A-Za-z0-9_.\\-\\[\\]]+code"
const BARE_SECRET_SUFFIX = `(?:token|secret|password|passwd|session|key|credential|auth|refresh|${LONG_CODE_SUFFIX})`
const JSON_SECRET_SUFFIX = `(?:token|secret|password|passwd|session|key|credential|auth|refresh|${LONG_CODE_SUFFIX})`
const PARAM_NAME = "[A-Za-z0-9_.\\-\\[\\]]*"
const QUERY_SECRET_PATTERN = new RegExp(`([?&#]${PARAM_NAME}${SECRET_SUFFIX}\\]?=)[^&\\s"']+`, "gi")
const BARE_SECRET_PATTERN = new RegExp(
  `(^|[\\s;,( ])(${PARAM_NAME}${BARE_SECRET_SUFFIX}\\]?=)[^&\\s"'\\],;)]+`,
  "gi"
)
const JSON_SECRET_PATTERN = new RegExp(`("[^"\\\\]*${JSON_SECRET_SUFFIX}"\\s*:\\s*")[^"]+(")`, "gi")

// postcode= 是郵遞區號不是密鑰：參數名正好是 postcode 或以 postcode
// 結尾（user[postcode]=、"postcode": …）時不脫敏；其他以 code 結尾
// 的參數（?code=、access_code=）仍遮蔽。
function isPostcodeParam(name: string): boolean {
  return name.replace(/\]$/, "").toLowerCase().endsWith("postcode")
}
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
const IPV4_PATTERN = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g
// IPv6：完整寫法至少 4 組（3 個冒號以上），壓縮寫法含 "::"。時間字串
//（08:00:00 只有 2 個冒號）不得誤判為 IPv6。
const IPV6_PATTERN =
  /\b(?:[0-9a-fA-F]{1,4}:){3,}[0-9a-fA-F]{1,4}\b|\b[0-9a-fA-F]{1,4}(?::[0-9a-fA-F]{0,4})*::[0-9a-fA-F:]*\b/g

export function maskEmail(value: string): string {
  const at = value.indexOf("@")
  if (at <= 0) return "***"
  return `${value[0]}***${value.slice(at)}`
}

export function maskIp(value: string): string {
  if (value.includes(":")) return `${value.split(":").slice(0, 4).join(":")}::***`
  const parts = value.split(".")
  if (parts.length === 4) return `${parts.slice(0, 3).join(".")}.***`
  return "***"
}

/** 自由文字脫敏：遮蔽 Bearer／Basic token、查詢參數密鑰、Email 與 IP
 *（供 message、Error、spool 原始行使用）。 */
export function redactFreeText(value: string): string {
  return value
    .replace(BEARER_PATTERN, "$1[redacted]")
    .replace(BASIC_PATTERN, "$1[redacted]")
    .replace(JSON_SECRET_PATTERN, (match, prefix: string, suffix: string) => {
      const key = prefix.match(/"([^"]+)"/)?.[1] ?? ""
      return isPostcodeParam(key) ? match : `${prefix}[redacted]${suffix}`
    })
    .replace(QUERY_SECRET_PATTERN, (match, group: string) => {
      // group 是 "?name=" 或 "&user[token]="：去掉分隔符與 "=" 得參數名。
      const name = group.slice(1, -1)
      return isPostcodeParam(name) ? match : `${group}[redacted]`
    })
    .replace(BARE_SECRET_PATTERN, (match, prefix: string, nameEquals: string) => {
      const name = nameEquals.slice(0, -1)
      return isPostcodeParam(name) ? match : `${prefix}${nameEquals}[redacted]`
    })
    .replace(EMAIL_PATTERN, (match) => maskEmail(match))
    .replace(IPV6_PATTERN, (match) => maskIp(match))
    .replace(IPV4_PATTERN, (match) => maskIp(match))
}

function isIpKey(key: string): boolean {
  if (/country/i.test(key)) return false
  const words = key.replace(/([a-z])([A-Z])/g, "$1 $2").split(/[\s_-]+/)
  return words.some((word) => {
    const lowered = word.toLowerCase()
    return lowered === "ip" || lowered === "ipaddress"
  })
}

function isSensitiveKey(key: string): boolean {
  // 獨立的 session 鍵（D #5）：鍵名正好是 "session" 時，值通常是
  // session token 字串；sessionId、sessionToken 則已由 token 規則覆蓋。
  return SENSITIVE_KEY.test(key) || key.toLowerCase() === "session"
}

export function redactValue(value: unknown, key?: string): unknown {
  if (typeof value === "string") {
    if (key && isSensitiveKey(key)) return "[redacted]"
    if (key && EMAIL_KEY.test(key)) return maskEmail(value)
    if (key && isIpKey(key)) return maskIp(value)
    if (key === "userAgent") return value.slice(0, 120)
    // 無鍵名的自由文字也要掃 Bearer／Email／IP：error、line 等欄位的值
    // 就是整段文字，不是結構化欄位。
    return redactFreeText(value)
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactFreeText(value.message),
      ...(value.stack ? { stack: redactFreeText(value.stack) } : {})
    }
  }
  if (Array.isArray(value)) return value.map((entry) => redactValue(entry, key))
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([entryKey, entryValue]) => [
        entryKey,
        redactValue(entryValue, entryKey)
      ])
    )
  }
  return value
}

const redactFormat = winston.format((info) => {
  for (const key of Object.keys(info)) {
    if (key === "level" || key === "timestamp") continue
    info[key] = redactValue(info[key], key === "message" ? undefined : key)
  }
  return info
})

export const logger = winston.createLogger({
  level: process.env.LOG_LEVEL ?? "info",
  format: winston.format.combine(winston.format.timestamp(), redactFormat(), winston.format.json()),
  transports: [
    new DailyRotateFile({
      filename: "logs/app-%DATE%.log",
      datePattern: "YYYY-MM-DD",
      maxFiles: "90d",
      maxSize: "100m"
    })
  ]
})

export const auditLogger = winston.createLogger({
  level: "info",
  format: winston.format.combine(winston.format.timestamp(), redactFormat(), winston.format.json()),
  transports: [
    new DailyRotateFile({
      filename: "logs/audit-%DATE%.log",
      datePattern: "YYYY-MM-DD",
      // 與 DB 稽核保留期一致：2 年（730 天）。之前 732 天是閏年寬限值，
      // 與 DB 的 2 年保留期不一致，現統一以 730 天為準（見 L14）。
      maxFiles: "730d",
      maxSize: "100m"
    })
  ]
})

if (process.env.NODE_ENV !== "production") {
  // Console transport 也要走同一套脫敏格式：transport 自訂 format 會取代
  // logger 層級的 format，只用 simple() 會讓開發／測試的 console 輸出
  // 原樣印出 token 與完整個資。
  const consoleFormat = winston.format.combine(redactFormat(), winston.format.simple())
  logger.add(new winston.transports.Console({ format: consoleFormat }))
  auditLogger.add(new winston.transports.Console({ format: consoleFormat }))
}

// 檔案 transport 失敗（例如目錄不可寫、磁碟已滿）時，winston 會發出 error 事件；
// 沒有監聽器時 Node 會直接拋出未處理錯誤，反而中斷正在處理的請求。這裡一律接手，
// 只把失敗訊息寫到標準錯誤，避免日誌本身成為服務中斷的原因。
function reportTransportFailure(scope: string) {
  return (cause: unknown) => {
    const message = cause instanceof Error ? cause.message : String(cause)
    // 固定格式字串：不把變數併入 console 的格式字串，避免格式符號影響輸出。
    console.error("[logger] transport error:", scope, message)
  }
}

logger.on("error", reportTransportFailure("app"))
auditLogger.on("error", reportTransportFailure("audit"))
