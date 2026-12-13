import type { AuditDbClient } from "@/lib/audit"
import { prisma } from "@/lib/prisma"

export const IP_SHARE_LIMIT_KEY = "max_attendance_per_ip_per_session"
export const IP_SHARE_LIMIT_MAX = 1000
/** 未設定時的預設同 IP 分享上限：3。0 = 明確關閉（僅管理員在 DB 明確設 0
 *  或環境變數明確設 0 時才關閉），避免教室 Wi-Fi NAT 誤殺與無限制分享
 *  之間的取捨預設倒向「啟用」。 */
export const DEFAULT_IP_SHARE_LIMIT = 3

function clamp(value: number) {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(IP_SHARE_LIMIT_MAX, Math.trunc(value)))
}

function envFallback(): number {
  const raw = process.env.MAX_ATTENDANCE_PER_IP_PER_SESSION
  // 未設定環境變數時預設啟用（3）；明確設 0 才是管理員刻意關閉。
  if (raw === undefined || raw.trim() === "") return DEFAULT_IP_SHARE_LIMIT
  const env = Number(raw)
  return Number.isFinite(env) ? clamp(env) : DEFAULT_IP_SHARE_LIMIT
}

export async function getIpShareLimit(client: AuditDbClient = prisma): Promise<number> {
  const row = await client.systemSetting.findUnique({ where: { key: IP_SHARE_LIMIT_KEY } })
  if (!row) return envFallback()
  const parsed = Number(row.value)
  return Number.isFinite(parsed) ? clamp(parsed) : envFallback()
}

/** 可傳入交易用戶端，讓設定寫入與稽核紀錄共用同一筆交易。 */
export async function setIpShareLimit(
  value: number,
  client: AuditDbClient = prisma
): Promise<number> {
  const safe = clamp(value)
  const stringValue = String(safe)
  await client.systemSetting.upsert({
    where: { key: IP_SHARE_LIMIT_KEY },
    create: { key: IP_SHARE_LIMIT_KEY, value: stringValue },
    update: { value: stringValue }
  })
  return safe
}
