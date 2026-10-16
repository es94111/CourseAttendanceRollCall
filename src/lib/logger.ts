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
