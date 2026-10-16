import winston from "winston"
import DailyRotateFile from "winston-daily-rotate-file"

export const logger = winston.createLogger({
  level: process.env.LOG_LEVEL ?? "info",
  format: winston.format.combine(winston.format.timestamp(), winston.format.json()),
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
  format: winston.format.combine(winston.format.timestamp(), winston.format.json()),
  transports: [
    new DailyRotateFile({
      filename: "logs/audit-%DATE%.log",
      datePattern: "YYYY-MM-DD",
      // 以天計算的檔案輪轉採寬限值，避免閏年使檔案早於兩個曆年被刪除。
      maxFiles: "732d",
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
