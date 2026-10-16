import { timingSafeEqual } from "node:crypto"
import { purgeExpiredLogs } from "@/lib/log-retention"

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
    return json({ error: "未授權" }, 401)
  }
  try {
    return json(await purgeExpiredLogs())
  } catch {
    // 不透過一般錯誤紀錄機制，避免清理失敗／未授權請求反而持續增加待清理資料。
    return json({ error: "紀錄清理失敗，請檢查資料庫與排程狀態" }, 500)
  }
}
