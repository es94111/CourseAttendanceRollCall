import type { NextRequest } from "next/server"
import { error } from "@/lib/api"
import { handlers } from "@/lib/auth"
import { checkConnectionAccess } from "@/lib/connection-access"

async function enforceAuthAccess(request: NextRequest) {
  const path = new URL(request.url).pathname
  const access = await checkConnectionAccess(request.headers, path)
  if (!access.allowed)
    // 改用 error() 讓此次封鎖也記錄到「錯誤紀錄」；access.reason 可能包含環境變數
    // 名稱或命中的封鎖規則內容，僅記錄於 detail 供管理後台查看，不回給使用者。
    return error("此連線來源已被封鎖，請聯絡課程管理員", 403, {
      code: "CONNECTION_BLOCKED",
      path,
      method: request.method,
      ipAddress: access.identity.ipAddress,
      ipCountry: access.identity.ipCountry,
      userAgent: access.identity.userAgent,
      detail: { internalReason: access.reason }
    })
  return null
}

export async function GET(request: NextRequest) {
  const blocked = await enforceAuthAccess(request)
  if (blocked) return blocked
  return handlers.GET(request)
}

export async function POST(request: NextRequest) {
  const blocked = await enforceAuthAccess(request)
  if (blocked) return blocked
  return handlers.POST(request)
}
