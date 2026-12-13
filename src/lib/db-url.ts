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
  // 單標籤主機（沒有點）：Docker compose 服務名、容器名、Kubernetes 短名等，
  // 一律由內部 DNS 解析，不會是公開網際網路主機。
  if (!host.includes(".")) return true
  return INTERNAL_HOSTNAME_SUFFIXES.some((suffix) => host.endsWith(suffix))
}

export function enforceDatabaseTls(connectionString: string): string {
  if (!connectionString) return connectionString
  let url: URL
  try {
    url = new URL(connectionString)
  } catch {
    return connectionString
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
    return false
  }
}
