// DATABASE_URL 的 TLS 強制：遠端 PostgreSQL 必須用 sslmode=require，否則
// 帳密與資料可能以明文走網路。
//
// 例外只給「明確的內部／本機」主機，因為那裡的 Postgres 通常沒開 TLS，
// 強制 require 會讓服務連不上：
// - 本機回環（localhost / 127.0.0.0/8 / ::1）
// - Docker 內部主機：compose 服務名等單標籤主機（db、postgres…）、
//   .internal / .local / .lan / .home.arpa / .docker.internal /
//   .svc.cluster.local / .cluster.local 等內部網域
// - RFC 1918 私有網段（10/8、172.16/12、192.168/16）、IPv6 ULA（fc00::/7）
//   與 link-local（169.254/16、fe80::/10）
// 公開網際網路主機（含帶點的網域名稱與公有 IP）一律強制 sslmode=require。
// 此模組不依賴 Prisma，prisma.config.ts 也可共用。

import { isIP } from "node:net"

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"])

const INTERNAL_HOSTNAME_SUFFIXES = [
  ".internal",
  ".local",
  ".lan",
  ".home.arpa",
  ".docker.internal",
  ".svc.cluster.local",
  ".cluster.local",
  ".intranet"
] as const

function isPrivateIpv4(octets: number[]): boolean {
  const [a, b] = octets
  if (a === 127) return true
  if (a === 10) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 169 && b === 254) return true
  return false
}

function isInternalIp(hostname: string): boolean {
  const kind = isIP(hostname)
  if (kind === 4) {
    const octets = hostname.split(".").map(Number)
    return octets.length === 4 && octets.every((n) => Number.isInteger(n)) && isPrivateIpv4(octets)
  }
  if (kind === 6) {
    const lowered = hostname.toLowerCase().replace(/^\[|\]$/g, "")
    if (lowered === "::1") return true
    // ULA fc00::/7：第一個 hextet 是 fc00–fdff；link-local fe80::/10：
    // 前 10 位元為 1111111010，即 fe80–febf。
    const first = Number.parseInt(lowered.split(":")[0] ?? "", 16)
    if (Number.isNaN(first)) return false
    return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80
  }
  return false
}

/** 主機是否屬於內部／本機（TLS 例外），否則視為遠端、必須強制 TLS。 */
export function isInternalDatabaseHost(hostname: string): boolean {
  const host = hostname
    .toLowerCase()
    .trim()
    .replace(/^\[|\]$/g, "")
  if (!host) return false
  if (LOCAL_HOSTS.has(host)) return true
  if (isInternalIp(host)) return true
  // 數字形式 IP（D #3）：inet_aton 風格的寫法——十六進位（0x7f000001）、
  // 十進位（2130706433）、八進位（017700000001）與每段混用進位
  // （0x7f.0.0.1）——在 isIP() 看來都不是 IP，會掉進下面的單標籤例外
  // 被當成內部主機。先還原成四段十進位再判斷；還原後是公有 IP 時
  // 必須強制 TLS。純數字主機不適用單標籤例外：還原失敗時 fail-closed
  // 回傳 false，不要當成 Docker 服務名放行。
  if (NUMERIC_HOST_PATTERN.test(host)) {
    const octets = parseNumericIpv4(host)
    return octets !== null && isPrivateIpv4(octets)
  }
  // 單標籤主機（沒有點）：Docker compose 服務名、容器名、Kubernetes 短名等，
  // 一律由內部 DNS 解析，不會是公開網際網路主機。
  if (!host.includes(".")) return true
  return INTERNAL_HOSTNAME_SUFFIXES.some((suffix) => host.endsWith(suffix))
}

// 全部由數字（十進位／八進位／十六進位）組成的單標籤或點分主機。
const NUMERIC_HOST_PATTERN = /^(?:0[xX][0-9a-fA-F]+|\d+)(?:\.(?:0[xX][0-9a-fA-F]+|\d+))*$/

function parseNumericPart(part: string): number | null {
  let value: number
  if (/^0[xX][0-9a-fA-F]+$/.test(part)) {
    value = Number.parseInt(part, 16)
  } else if (/^0[0-7]+$/.test(part) && part.length > 1) {
    value = Number.parseInt(part.slice(1), 8)
  } else if (/^\d+$/.test(part)) {
    value = Number(part)
  } else {
    return null
  }
  return Number.isSafeInteger(value) && value >= 0 && value <= 255 ? value : null
}

/** 把數字形式 IP 還原成四段十進位；不是合法數字 IP 時回傳 null。 */
export function parseNumericIpv4(host: string): number[] | null {
  const parts = host.split(".")
  if (parts.length === 1) {
    const part = parts[0] ?? ""
    let value: number
    if (/^0[xX][0-9a-fA-F]+$/.test(part)) {
      value = Number.parseInt(part, 16)
    } else if (/^0[0-7]+$/.test(part) && part.length > 1) {
      value = Number.parseInt(part.slice(1), 8)
    } else if (/^\d+$/.test(part)) {
      value = Number(part)
    } else {
      return null
    }
    if (!Number.isSafeInteger(value) || value < 0 || value > 0xffffffff) return null
    return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]
  }
  if (parts.length === 4) {
    const octets = parts.map(parseNumericPart)
    return octets.every((octet) => octet !== null) ? (octets as number[]) : null
  }
  return null
}

export function enforceDatabaseTls(connectionString: string): string {
  if (!connectionString) return connectionString
  let url: URL
  try {
    url = new URL(connectionString)
  } catch {
    // 非 URL 字串 fail-closed（D Low-1）：舊行為是原樣放行，遠端資料庫
    // 可能以明文連線而不被發現。鍵值格式（host=... password=...）另外
    // 處理：已有 sslmode=require 或主機為內部／本機才放行，否則拒絕；
    // 既非 URL 也非鍵值格式的字串直接拒絕，不要靜默放行。
    const kv = parseKeyValueConnectionString(connectionString)
    if (!kv) {
      throw new Error("DATABASE_URL 不是有效網址或鍵值格式")
    }
    const host = kv.host ?? kv.hostaddr ?? ""
    if (kv.sslmode === "require" || !host || isInternalDatabaseHost(host)) {
      return connectionString
    }
    throw new Error("DATABASE_URL 連線遠端資料庫必須使用 sslmode=require（或改用 URL 格式）")
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") return connectionString
  if (isInternalDatabaseHost(url.hostname)) return connectionString
  // 遠端：無論原本是 disable / prefer / 未設定，一律改為 require。
  url.searchParams.set("sslmode", "require")
  return url.toString()
}

export function databaseUrlRequiresTls(connectionString: string): boolean {
  if (!connectionString) return false
  try {
    const url = new URL(connectionString)
    return !isInternalDatabaseHost(url.hostname)
  } catch {
    // 解析失敗時 fail-closed（D Low-1）：視為需要 TLS，不要回 false
    // 讓呼叫端誤以為本機連線而放行明文。鍵值格式則按主機與 sslmode 判斷。
    const kv = parseKeyValueConnectionString(connectionString)
    if (!kv) return true
    if (kv.sslmode === "require") return false
    const host = kv.host ?? kv.hostaddr ?? ""
    return Boolean(host) && !isInternalDatabaseHost(host)
  }
}

/**
 * 解析 libpq 鍵值格式連線字串（host=... port=... dbname=... password=...）：
 * 每個以空白分隔的 token 都必須是 key=value（值可加單引號），否則回傳 null。
 * 單引號內的空白不切分；PostgreSQL 的 '' 跳脫不在此處理——無法解析時
 * 回傳 null，由呼叫端 fail-closed。
 */
export function parseKeyValueConnectionString(
  connectionString: string
): Record<string, string> | null {
  const trimmed = connectionString.trim()
  if (!trimmed || trimmed.includes("://")) return null
  const tokens: string[] = []
  let current = ""
  let inQuotes = false
  for (let i = 0; i < trimmed.length; i += 1) {
    const character = trimmed[i] ?? ""
    if (character === "'" && !inQuotes) {
      inQuotes = true
      current += character
    } else if (character === "'" && inQuotes) {
      // 連續兩個單引號是跳脫的單引號，留在值內。
      if (trimmed[i + 1] === "'") {
        current += "''"
        i += 1
      } else {
        inQuotes = false
        current += character
      }
    } else if (!inQuotes && /\s/.test(character)) {
      if (current) {
        tokens.push(current)
        current = ""
      }
    } else {
      current += character
    }
  }
  if (inQuotes) return null
  if (current) tokens.push(current)
  if (tokens.length === 0) return null
  const result: Record<string, string> = {}
  for (const token of tokens) {
    const equals = token.indexOf("=")
    if (equals <= 0) return null
    const key = token.slice(0, equals)
    let value = token.slice(equals + 1)
    if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
      value = value.slice(1, -1).replaceAll("''", "'")
    }
    result[key] = value
  }
  return result
}
