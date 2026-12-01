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

// 避免 Map 無限成長：達到追蹤上限時，先清掉所有已過期的視窗再寫入。
const MAX_TRACKED_KEYS = 10_000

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
  if (!existing || existing.resetAt <= now) {
    if (windows.size >= MAX_TRACKED_KEYS) {
      for (const [trackedKey, tracked] of windows) {
        if (tracked.resetAt <= now) windows.delete(trackedKey)
      }
    }
    windows.set(key, { count: 1, resetAt: now + options.windowMs })
    return { allowed: true, remaining: Math.max(0, options.limit - 1), retryAfterSeconds: 0 }
  }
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

// 僅供測試重置狀態，正式流程不應呼叫。
export function resetRateLimits() {
  windows.clear()
}
