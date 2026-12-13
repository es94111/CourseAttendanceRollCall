import { createHash } from "node:crypto"
import { prisma } from "@/lib/prisma"

// QR token 每人單次使用：QR Code token 本身是 bearer token，任何人拿到連結
// 都能替自己點名。認領以 (tokenHash, userId) 複合主鍵記錄（只存 token 的
// SHA-256 指紋，不存 token 原文）：同一帳號對同一 token 只能成功認領一次，
// 重送（網路重試）由點名路由的既有去重邏輯回傳 duplicate；不同帳號用同一
// 串 token 各自第一次提交都成功——老師投影的 QR code 是全班共用的，
// v0.14.0 的全域單次認領（tokenHash 主鍵）會讓每輪只有第一人成功，大班
// 50 人根本無法正常點名，那是修復引入的功能回歸，v0.14.1 改回每人單次。
// 指紋表以 (tokenHash, userId) 為主鍵，寫入競態由唯一約束裁定。

export function qrTokenFingerprint(token: string): string {
  return createHash("sha256").update(token).digest("hex")
}

export type QrTokenClaim = { ok: true; duplicate: boolean }

type QrTokenUseClient = {
  qrTokenUse: {
    create: (args: {
      data: { tokenHash: string; sessionId: string; userId: string }
    }) => Promise<unknown>
  }
}

export async function claimQrToken(
  token: string,
  sessionId: string,
  userId: string,
  client: QrTokenUseClient = prisma as unknown as QrTokenUseClient
): Promise<QrTokenClaim> {
  // 寫入路徑的獨立清理（A L4）：不要只依賴每日 log-retention 排程——
  // 排程停擺時指紋表會無限成長。每小時最多順手清一次（best-effort，
  // 不阻塞點名、不影響認領結果），每日排程仍是主要的清理途徑。
  // 必須順序 await，不可用 void 並行觸發（E 備註）：Prisma 交易客戶端
  // 不保證同一交易內並行查詢的語意，清理與其後的認領寫入在同一 tx
  // 客戶端並行執行可能出錯；順序執行時清理先完成、認領後寫入，兩者
  // 不重疊。清理失敗不影響認領（內部已 catch）。
  await maybePurgeQrTokenUses(client)
  const tokenHash = qrTokenFingerprint(token)
  try {
    await client.qrTokenUse.create({ data: { tokenHash, sessionId, userId } })
    return { ok: true, duplicate: false }
  } catch (cause) {
    const code =
      cause && typeof cause === "object" && "code" in cause
        ? (cause as { code?: unknown }).code
        : null
    if (code !== "P2002") throw cause
    // 唯一約束衝突：主鍵是 (tokenHash, userId)，衝突只可能是同一帳號
    // 對同一 token 的重送（不同帳號是不同主鍵，不會衝突），直接視為重複。
    return { ok: true, duplicate: true }
  }
}

/** 指紋表總量上限（A L4）：超過此列數時 purge 刪掉最舊的超額列。 */
export const MAX_QR_TOKEN_USES = 100_000

const QR_TOKEN_PURGE_INTERVAL_MS = 60 * 60 * 1000
let lastQrTokenPurgeAt = 0

/** 僅供測試重置寫入路徑的清理節流，正式流程不應呼叫。 */
export function resetQrTokenPurgeThrottleForTests(): void {
  lastQrTokenPurgeAt = 0
}

async function maybePurgeQrTokenUses(client: QrTokenUseClient): Promise<void> {
  const now = Date.now()
  if (now - lastQrTokenPurgeAt < QR_TOKEN_PURGE_INTERVAL_MS) return
  lastQrTokenPurgeAt = now
  // 假客戶端（單元測試）可能沒有 deleteMany：清理是 best-effort，
  // 失敗一律吞掉，不可讓清理失敗拖垮點名。
  try {
    await purgeExpiredQrTokenUses(24 * 60 * 60 * 1000, client as never)
  } catch {
    // best-effort 清理失敗不影響認領。
  }
}

/** 清理超過保留期的 token 認領紀錄（token 本身的有效期只有數十秒，保留 1 天已足夠去重）。 */
export async function purgeExpiredQrTokenUses(
  olderThanMs = 24 * 60 * 60 * 1000,
  client: {
    qrTokenUse: { deleteMany: (args: { where: { usedAt: { lt: Date } } }) => Promise<unknown> }
    $queryRaw?: (strings: TemplateStringsArray, ...values: unknown[]) => Promise<unknown>
  } = prisma as never
): Promise<void> {
  await client.qrTokenUse.deleteMany({
    where: { usedAt: { lt: new Date(Date.now() - olderThanMs) } }
  })
  // 總量上限（A L4）：只清過期列不夠——排程停擺時表仍會無限成長。
  // 刪掉最舊的超額列；沒有 $queryRaw 的呼叫端（單元測試假用戶端）跳過此步。
  if (typeof client.$queryRaw === "function") {
    await client.$queryRaw`
      DELETE FROM "qr_token_uses"
      WHERE "tokenHash" IN (
        SELECT "tokenHash" FROM "qr_token_uses"
        ORDER BY "usedAt" ASC
        LIMIT GREATEST(0, (SELECT COUNT(*) FROM "qr_token_uses") - ${MAX_QR_TOKEN_USES})
      )
    `
  }
}
