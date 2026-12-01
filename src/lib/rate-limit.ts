// 程序內（in-memory）固定視窗速率限制。
//
// 注意：計數只存在於單一 Node 程序的記憶體中，多副本部署時各副本獨立
// 計算，上限會隨副本數放大。用途是替點名等高敏感端點擋下單一來源的
// 異常高頻嘗試（例如重複猜測 QR Code token、自動化重送），屬於縱深
// 防禦的一環，不取代反向代理／WAF 層級的流量控管。

type RateLimitWindow = {
  count: number
  resetAt: number
}

const windows = new Map<string, RateLimitWindow>()

// 追蹤 key 數量硬上限：記憶體用量必須有界，不可被大量不同
// 帳號／IP 的 key 撐爆。
const MAX_TRACKED_KEYS = 10_000

// 過期視窗清理的全表掃描節流間隔：達上限後若每次寫入都掃全表，
// 攻擊者只要持續送新 key 就能造成 O(n)／每次的二次方成本。同一
// 間隔內只掃一次，掃描之間的新 key 直接走下方 overflow 政策。
const CLEANUP_INTERVAL_MS = 30_000
let lastCleanupAt = Number.NEGATIVE_INFINITY

function cleanupExpiredWindows(now: number) {
  for (const [trackedKey, tracked] of windows) {
    if (tracked.resetAt <= now) windows.delete(trackedKey)
  }
}

export type RateLimitResult = {
  allowed: boolean
  remaining: number
  retryAfterSeconds: number
}

export function checkRateLimit(
  key: string,
  options: { limit: number; windowMs: number },
  now = Date.now()
): RateLimitResult {
  const existing = windows.get(key)
  if (existing && existing.resetAt > now) {
    if (existing.count >= options.limit) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000))
      }
    }
    existing.count += 1
    return { allowed: true, remaining: options.limit - existing.count, retryAfterSeconds: 0 }
  }
  // 需要為此 key 建立新視窗（新 key，或舊視窗已過期）。
  // 舊 key 覆寫不增加總數，不受上限影響；只有全新 key 受上限控管。
  if (!existing && windows.size >= MAX_TRACKED_KEYS) {
    if (now - lastCleanupAt >= CLEANUP_INTERVAL_MS) {
      lastCleanupAt = now
      cleanupExpiredWindows(now)
    }
    if (windows.size >= MAX_TRACKED_KEYS) {
      // Overflow 政策：fail-closed。達上限且清理無法回收時，新 key
      // 直接視為被限流且不寫入 Map，確保追蹤數永遠不超過上限。
      // 不採「淘汰最舊視窗」：攻擊者可用大量新 key 把正常使用者的
      // 視窗逐出、重置其計數，反而瓦解限流本身。代價是極端洪峰下
      // 新來源會被暫擋，但點名場景的正常不同來源數遠低於上限，
      // 且已追蹤中的 key 完全不受影響。
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.max(1, Math.ceil(options.windowMs / 1000))
      }
    }
  }
  windows.set(key, { count: 1, resetAt: now + options.windowMs })
  return { allowed: true, remaining: Math.max(0, options.limit - 1), retryAfterSeconds: 0 }
}

// 僅供測試重置狀態，正式流程不應呼叫。
export function resetRateLimits() {
  windows.clear()
  lastCleanupAt = Number.NEGATIVE_INFINITY
}
