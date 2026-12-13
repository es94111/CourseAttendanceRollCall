import winston from "winston"
import DailyRotateFile from "winston-daily-rotate-file"

// 日誌脫敏（L14）：檔案日誌是長期留存的副本，不得含可直接冒用的密鑰與完整個資。
// - 密鑰類欄位（token / secret / password / apiKey / authorization）一律 [redacted]
// - Email 只留網域（a***@school.edu）；IP 只留前段（203.0.113.xxx / IPv6 前 4 組）
// - User-Agent 截斷到 120 字元
// DB 內的稽核／錯誤紀錄仍保存完整值供管理員調查（需 DB 存取權），檔案副本才脫敏。
const SENSITIVE_KEY = /token|secret|password|passwd|api[-_]?key|authorization|sessiontoken|refresh/i
const EMAIL_KEY = /email/i
const IP_KEY = /^ip(address)?$/i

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

export function redactValue(value: unknown, key?: string): unknown {
  if (typeof value === "string") {
    if (key && SENSITIVE_KEY.test(key)) return "[redacted]"
    if (key && EMAIL_KEY.test(key)) return maskEmail(value)
    if (key && IP_KEY.test(key)) return maskIp(value)
    if (key === "userAgent") return value.slice(0, 120)
    return value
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
    if (key === "level" || key === "message" || key === "timestamp") continue
    info[key] = redactValue(info[key], key)
  }
  // message 本身若含 token（例如錯誤訊息帶入 Authorization 標頭）也遮蔽常見格式。
  if (typeof info.message === "string") {
    info.message = info.message.replace(/(Bearer\s+)[^\s"']+/gi, "$1[redacted]")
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
  logger.add(new winston.transports.Console({ format: winston.format.simple() }))
  auditLogger.add(new winston.transports.Console({ format: winston.format.simple() }))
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
