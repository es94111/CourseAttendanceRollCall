interface IpinfoLiteResponse {
  country_code?: unknown
  country?: unknown
  asn?: unknown
  as_name?: unknown
}

export interface IpinfoLookupResult {
  ipCountry: string | null
  ipCountryName: string | null
  ipAsn: string | null
  ipAsnName: string | null
}

function normalizeCountryCode(value: unknown) {
  if (typeof value !== "string") return null
  const country = value.trim().toUpperCase()
  return /^[A-Z0-9]{2}$/.test(country) ? country : null
}

function normalizeCountryName(value: unknown) {
  if (typeof value !== "string") return null
  const country = value.trim()
  return country ? country : null
}

export function normalizeAsn(value: unknown) {
  if (typeof value !== "string") return null
  const trimmed = value.trim().toUpperCase()
  if (!trimmed) return null
  const withoutPrefix = trimmed.startsWith("AS") ? trimmed.slice(2) : trimmed
  if (!/^\d+$/.test(withoutPrefix)) return null
  return `AS${withoutPrefix}`
}

function normalizeAsnName(value: unknown) {
  if (typeof value !== "string") return null
  const name = value.trim()
  return name ? name : null
}

const EMPTY_RESULT: IpinfoLookupResult = {
  ipCountry: null,
  ipCountryName: null,
  ipAsn: null,
  ipAsnName: null
}

export function parseIpinfoLiteResponse(data: unknown): IpinfoLookupResult {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return EMPTY_RESULT
  }
  const response = data as IpinfoLiteResponse
  return {
    ipCountry: normalizeCountryCode(response.country_code),
    ipCountryName: normalizeCountryName(response.country),
    ipAsn: normalizeAsn(response.asn),
    ipAsnName: normalizeAsnName(response.as_name)
  }
}

// 每個需要身分檢查的請求（含未登入即可觸發的路由）都會查詢來源 IP 的國家／ASN，
// 因此對外查詢必須有界：
// - 逾時：IPinfo 變慢或無回應時，不可讓所有請求一起卡住。
// - 快取：同一 IP 短時間內只查一次，避免重複請求耗盡 IPinfo 配額並拖慢回應。
const LOOKUP_TIMEOUT_MS = 2_500
const CACHE_TTL_MS = 10 * 60_000
const CACHE_MAX_ENTRIES = 5_000

const lookupCache = new Map<string, { expiresAt: number; value: IpinfoLookupResult }>()

function readCachedLookup(ipAddress: string, now: number) {
  const cached = lookupCache.get(ipAddress)
  if (!cached) return null
  if (cached.expiresAt <= now) {
    lookupCache.delete(ipAddress)
    return null
  }
  return cached.value
}

function storeCachedLookup(ipAddress: string, value: IpinfoLookupResult, now: number) {
  if (!lookupCache.has(ipAddress) && lookupCache.size >= CACHE_MAX_ENTRIES) {
    // 快取只是加速用，淘汰最早寫入的項目即可（Map 依插入順序迭代），確保用量有界。
    const oldestKey = lookupCache.keys().next().value
    if (oldestKey !== undefined) lookupCache.delete(oldestKey)
  }
  lookupCache.set(ipAddress, { expiresAt: now + CACHE_TTL_MS, value })
}

// 僅供測試重置狀態，正式流程不應呼叫。
export function resetIpinfoCache() {
  lookupCache.clear()
}

export async function lookupIpinfo(
  ipAddress: string | null | undefined
): Promise<IpinfoLookupResult> {
  const token = process.env.IPINFO_TOKEN
  if (!ipAddress || !token) return EMPTY_RESULT

  const now = Date.now()
  const cached = readCachedLookup(ipAddress, now)
  if (cached) return cached

  try {
    const response = await fetch(`https://api.ipinfo.io/lite/${encodeURIComponent(ipAddress)}`, {
      headers: { Authorization: `Bearer ${token}` },
      // 帶 token 的請求不得跟隨重新導向（B Low-3）。
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS)
    })
    // 失敗（含逾時、配額用盡）不快取：下次請求仍會重試，避免把暫時性錯誤固定下來。
    if (!response.ok) return EMPTY_RESULT
    const result = parseIpinfoLiteResponse(await response.json())
    storeCachedLookup(ipAddress, result, now)
    return result
  } catch {
    return EMPTY_RESULT
  }
}

export const lookupIpinfoCountry = lookupIpinfo
