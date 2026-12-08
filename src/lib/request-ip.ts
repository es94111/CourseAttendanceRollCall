import { isIP } from "node:net"

export type TrustedProxyMode = "cloudflare" | "forwarded" | "none"

function trustedProxyMode(): TrustedProxyMode {
  const raw = process.env.TRUSTED_PROXY_MODE?.trim().toLowerCase()
  if (raw === "cloudflare" || raw === "forwarded" || raw === "none") return raw
  return "cloudflare"
}

function splitHeader(value: string | null): string[] {
  return (
    value
      ?.split(",")
      .map((item) => item.trim())
      .filter(Boolean) ?? []
  )
}

function validIp(value: string | null | undefined): string | null {
  if (!value) return null
  const trimmed = value.trim()
  return trimmed && isIP(trimmed) !== 0 ? trimmed : null
}

function normalizeCountryCode(value: string | null) {
  const country = splitHeader(value)[0]?.toUpperCase() ?? null
  return country && /^[A-Z0-9]{2}$/.test(country) ? country : null
}

function rightmostForwarded(headers: Headers): string | null {
  const parts = splitHeader(headers.get("x-forwarded-for"))
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const ip = validIp(parts[i])
    if (ip) return ip
  }
  return null
}

export function getClientIpMetadata(headers: Headers) {
  const mode = trustedProxyMode()
  if (mode === "none") return { ipAddress: null, ipCountry: null }

  if (mode === "cloudflare") {
    const cfIp = validIp(headers.get("cf-connecting-ip"))
    // Only Cloudflare's own header is trustworthy in this mode. Falling back to
    // x-forwarded-for would let a client that bypasses Cloudflare (direct hit on
    // the origin) forge its IP and evade IP/country block rules and the
    // per-IP check-in share limit.
    if (!cfIp) return { ipAddress: null, ipCountry: null }
    return { ipAddress: cfIp, ipCountry: normalizeCountryCode(headers.get("cf-ipcountry")) }
  }

  const forwarded = rightmostForwarded(headers)
  if (forwarded) {
    return { ipAddress: forwarded, ipCountry: null }
  }

  return { ipAddress: null, ipCountry: null }
}

function expandIpv6(ip: string): string[] | null {
  let text = ip.toLowerCase()
  const zone = text.indexOf("%")
  if (zone >= 0) text = text.slice(0, zone)
  // 內嵌 IPv4 的寫法（例如 ::ffff:203.0.113.10）先換成兩組十六進位。
  const lastColon = text.lastIndexOf(":")
  const tail = text.slice(lastColon + 1)
  if (tail.includes(".")) {
    const octets = tail.split(".").map(Number)
    if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
      return null
    }
    const high = ((octets[0] << 8) | octets[1]).toString(16)
    const low = ((octets[2] << 8) | octets[3]).toString(16)
    text = `${text.slice(0, lastColon + 1)}${high}:${low}`
  }
  const halves = text.split("::")
  if (halves.length > 2) return null
  const left = halves[0] ? halves[0].split(":") : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : []
  const missing = halves.length === 2 ? 8 - left.length - right.length : 0
  if (missing < 0) return null
  const groups = [...left, ...Array<string>(missing).fill("0"), ...right]
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null
  return groups.map((group) => group.replace(/^0+(?=.)/, ""))
}

/**
 * 限流與去重用的「來源」鍵。
 *
 * IPv6 用戶端通常掌握整個 /64，逐一更換位址就能讓「每個來源」的上限形同虛設，
 * 因此 IPv6 以 /64 前綴視為同一來源；IPv4（含 IPv4-mapped IPv6）維持單一位址。
 * 低 32 位元內嵌 IPv4 的特殊前綴（::/64 與 NAT64 的 64:ff9b::/64）底下每個位址
 * 代表不同的主機，不可整段併成一個來源，改用完整位址。
 * 無法辨識來源時一律歸到同一個 "unknown"。
 */
export function sourceNetworkKey(ipAddress: string | null | undefined): string {
  if (!ipAddress) return "unknown"
  if (isIP(ipAddress) !== 6) return ipAddress
  const groups = expandIpv6(ipAddress)
  if (!groups) return ipAddress.toLowerCase()
  const mapped = groups.slice(0, 5).every((group) => group === "0") && groups[5] === "ffff"
  if (mapped) {
    const high = Number.parseInt(groups[6], 16)
    const low = Number.parseInt(groups[7], 16)
    return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`
  }
  const prefix = groups.slice(0, 4).join(":")
  if (prefix === "0:0:0:0" || prefix === "64:ff9b:0:0") return groups.join(":")
  return `${prefix}::/64`
}

export { formatIpLocation } from "@/lib/ip-format"
