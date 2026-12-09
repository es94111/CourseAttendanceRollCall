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

// 追蹤 key 數量硬上限：記憶體用量必須有界，不可被大量不同
// 帳號／IP 的 key 撐爆。
const MAX_TRACKED_KEYS = 10_000

// 過期視窗清理的全表掃描節流間隔：達上限後若每次寫入都掃全表，
// 攻擊者只要持續送新 key 就能造成 O(n)／每次的二次方成本。同一
// 間隔內只掃一次，掃描之間的新 key 直接走下方 overflow 政策。
const CLEANUP_INTERVAL_MS = 30_000

export type RateLimitResult = {
  allowed: boolean
  remaining: number
  retryAfterSeconds: number
}

export type RateLimitOptions = { limit: number; windowMs: number }

/**
 * 不消耗額度的查詢結果：
 * - allowed：此刻呼叫 check 會通過
 * - limited：此 key 在目前視窗內的額度已用完
 * - full：key 表已滿，無法為新的 key 建立視窗
 */
export type RateLimitPeek = "allowed" | "limited" | "full"

export interface RateLimiter {
  check(key: string, options: RateLimitOptions, now?: number): RateLimitResult
  /**
   * 查詢 check 是否會通過，但不計入額度。用於「兩層限流都通過才算數」的情境：
   * 先 peek 內層、再 check 外層，外層拒絕時就不會白白耗掉內層的額度。
   */
  peek(key: string, options: RateLimitOptions, now?: number): RateLimitPeek
  /** 僅供測試重置狀態，正式流程不應呼叫。 */
  reset(): void
}

/**
 * 建立一個獨立的限流器（各自擁有 key 表與上限）。
 *
 * 不同用途必須使用不同的限流器：key 表達上限時採 fail-closed，若把
 * 「未登入也能產生 key」的用途（例如封鎖紀錄去重）與點名限流放在同一張表，
 * 外部流量就能把表塞滿，連帶讓正常學生的點名被暫擋。
 */
export function createRateLimiter(maxTrackedKeys = MAX_TRACKED_KEYS): RateLimiter {
  const windows = new Map<string, RateLimitWindow>()
  let lastCleanupAt = Number.NEGATIVE_INFINITY

  function cleanupExpiredWindows(now: number) {
    for (const [trackedKey, tracked] of windows) {
      if (tracked.resetAt <= now) windows.delete(trackedKey)
    }
  }

  // 表滿時嘗試回收過期視窗（有節流），回傳是否還能容納新的 key。
  function hasRoomForNewKey(now: number) {
    if (windows.size < maxTrackedKeys) return true
    if (now - lastCleanupAt >= CLEANUP_INTERVAL_MS) {
      lastCleanupAt = now
      cleanupExpiredWindows(now)
    }
    return windows.size < maxTrackedKeys
  }

  function peek(key: string, options: RateLimitOptions, now = Date.now()): RateLimitPeek {
    const existing = windows.get(key)
    if (existing && existing.resetAt > now) {
      return existing.count < options.limit ? "allowed" : "limited"
    }
    // 過期的舊 key 覆寫不增加總數；只有全新的 key 需要空位。
    if (existing || hasRoomForNewKey(now)) return "allowed"
    return "full"
  }

  function check(key: string, options: RateLimitOptions, now = Date.now()): RateLimitResult {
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
    if (!existing && !hasRoomForNewKey(now)) {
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
    windows.set(key, { count: 1, resetAt: now + options.windowMs })
    return { allowed: true, remaining: Math.max(0, options.limit - 1), retryAfterSeconds: 0 }
  }

  function reset() {
    windows.clear()
    lastCleanupAt = Number.NEGATIVE_INFINITY
  }

  return { check, peek, reset }
}

// 預設限流器：供點名端點使用（key 一律以登入帳號為準，見 attendance route）。
const defaultLimiter = createRateLimiter()

export function checkRateLimit(
  key: string,
  options: RateLimitOptions,
  now = Date.now()
): RateLimitResult {
  return defaultLimiter.check(key, options, now)
}

// 僅供測試重置狀態，正式流程不應呼叫。
export function resetRateLimits() {
  defaultLimiter.reset()
}
