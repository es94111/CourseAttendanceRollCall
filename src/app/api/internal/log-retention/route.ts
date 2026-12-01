import { timingSafeEqual } from "node:crypto"
import { purgeExpiredLogs } from "@/lib/log-retention"
import { logger } from "@/lib/logger"

export const runtime = "nodejs"

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } })
}

export async function POST(request: Request) {
  const expected = process.env.LOG_RETENTION_TOKEN?.trim()
  if (!expected || Buffer.byteLength(expected) < 32) {
    return json({ error: "紀錄清理尚未設定" }, 503)
  }
  const match = /^Bearer ([^\s]+)$/i.exec(request.headers.get("authorization") ?? "")
  const actualBytes = Buffer.from(match?.[1] ?? "")
  const expectedBytes = Buffer.from(expected)
  if (expectedBytes.length !== actualBytes.length || !timingSafeEqual(expectedBytes, actualBytes)) {
    // 只寫檔案日誌、不進資料庫：避免未授權嘗試灌大待清理的資料表，同時仍留痕可查。
    logger.warn("log_retention_unauthorized", { path: "/api/internal/log-retention" })
    return json({ error: "未授權" }, 401)
  }
  try {
    return json(await purgeExpiredLogs())
  } catch (cause) {
    // 不透過一般錯誤紀錄機制，避免清理失敗／未授權請求反而持續增加待清理資料；
    // 改以檔案日誌留痕，讓排程壞掉時仍有線索。
    logger.error("log_retention_failed", {
      error: cause instanceof Error ? cause.message : String(cause)
    })
    return json({ error: "紀錄清理失敗，請檢查資料庫與排程狀態" }, 500)
  }
}
