import { createHash } from "node:crypto"
import { prisma } from "@/lib/prisma"

// QR token 單次使用：QR Code token 本身是 bearer token，任何人拿到連結都能
// 替別人點名。第一次成功驗證的使用者即「認領」該 token（以 token 的 SHA-256
// 指紋記錄，不存 token 原文）；同一 token 再由不同帳號提交時拒絕，同一帳號
// 重送（網路重試）則放行，由點名路由的既有去重邏輯回傳 duplicate。
// 指紋表以 tokenHash 為主鍵，並發寫入競態由唯一約束裁定，勝者認領。

export function qrTokenFingerprint(token: string): string {
  return createHash("sha256").update(token).digest("hex")
}

export type QrTokenClaim =
  | { ok: true; duplicate: boolean }
  | { ok: false; reason: "already_claimed_by_other_user" }

type QrTokenUseClient = {
  qrTokenUse: {
    create: (args: {
      data: { tokenHash: string; sessionId: string; userId: string }
    }) => Promise<unknown>
    findUnique: (args: { where: { tokenHash: string } }) => Promise<{ userId: string } | null>
  }
}

export async function claimQrToken(
  token: string,
  sessionId: string,
  userId: string,
  client: QrTokenUseClient = prisma as unknown as QrTokenUseClient
): Promise<QrTokenClaim> {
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
    // 唯一約束衝突：已有認領紀錄，確認是同一人重送還是他人冒用。
    const existing = await client.qrTokenUse.findUnique({ where: { tokenHash } })
    if (existing && existing.userId === userId) return { ok: true, duplicate: true }
    return { ok: false, reason: "already_claimed_by_other_user" }
  }
}

/** 清理超過保留期的 token 認領紀錄（token 本身的有效期只有數十秒，保留 1 天已足夠去重）。 */
export async function purgeExpiredQrTokenUses(
  olderThanMs = 24 * 60 * 60 * 1000,
  client: {
    qrTokenUse: { deleteMany: (args: { where: { usedAt: { lt: Date } } }) => Promise<unknown> }
  } = prisma as never
): Promise<void> {
  await client.qrTokenUse.deleteMany({
    where: { usedAt: { lt: new Date(Date.now() - olderThanMs) } }
  })
}
