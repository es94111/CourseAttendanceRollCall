import { isIP } from "node:net"
import { writeAuditLogBestEffort } from "@/lib/audit"
import { lookupIpinfo, normalizeAsn } from "@/lib/ipinfo"
import { logger } from "@/lib/logger"
import { prisma } from "@/lib/prisma"
import { createRateLimiter } from "@/lib/rate-limit"
import { getClientIpMetadata, sourceNetworkKey } from "@/lib/request-ip"

export type ConnectionAccessAction = "allow" | "block"
export type ConnectionAccessTargetType = "country" | "ip" | "asn"

export interface ConnectionAccessRuleInput {
  action: ConnectionAccessAction
  targetType: ConnectionAccessTargetType
  value: string
  note?: string | null
  enabled?: boolean
}

export interface ConnectionIdentity {
  ipAddress: string | null
  ipCountry: string | null
  ipCountryName?: string | null
  ipAsn?: string | null
  ipAsnName?: string | null
  userAgent?: string | null
  path?: string | null
}

interface ParsedIpCidr {
  ip: string
  prefix: number
  version: 4 | 6
}

function parseIpCidr(value: string): ParsedIpCidr | null {
  const [ip, prefixText] = value.split("/")
  if (!ip || !prefixText || value.split("/").length !== 2) return null
  const version = isIP(ip)
  if (!version || !/^\d+$/.test(prefixText)) return null
  const ipVersion: 4 | 6 = version === 4 ? 4 : 6
  const prefix = Number(prefixText)
  const maxPrefix = ipVersion === 4 ? 32 : 128
  if (prefix < 0 || prefix > maxPrefix) return null
  return { ip, prefix, version: ipVersion }
}

function normalizeIpRuleValue(value: string) {
  const cidr = parseIpCidr(value)
  if (cidr) return `${cidr.ip}/${cidr.prefix}`
  if (isIP(value)) return value
  throw new Error("IP 格式不正確，請輸入單一 IP 或 CIDR 網段，例如 203.0.113.10 或 173.245.48.0/20")
}

function normalizeAsnRuleValue(value: string) {
  const asn = normalizeAsn(value)
  if (!asn) throw new Error("ASN 格式不正確，請輸入 AS 編號，例如 AS15169 或 15169")
  return asn
}

function ipv4ToBigInt(ip: string) {
  const parts = ip.split(".")
  if (parts.length !== 4) return null
  let value = 0n
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null
    const octet = Number(part)
    if (octet < 0 || octet > 255) return null
    value = (value << 8n) + BigInt(octet)
  }
  return value
}

function ipv6ToBigInt(ip: string) {
  const [leftText, rightText, extra] = ip.toLowerCase().split("::")
  if (extra !== undefined) return null
  const left = leftText ? leftText.split(":") : []
  const right = rightText ? rightText.split(":") : []
  const hasCompression = ip.includes("::")
  const missing = hasCompression ? 8 - left.length - right.length : 0
  const groups = hasCompression
    ? [...left, ...Array(Math.max(0, missing)).fill("0"), ...right]
    : ip.split(":")
  if (groups.length !== 8) return null
  let value = 0n
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null
    value = (value << 16n) + BigInt(Number.parseInt(group, 16))
  }
  return value
}

function ipToBigInt(ip: string, version: 4 | 6) {
  return version === 4 ? ipv4ToBigInt(ip) : ipv6ToBigInt(ip)
}

export function ipRuleMatches(ruleValue: string, ipAddress: string | null | undefined) {
  if (!ipAddress) return false
  const ipVersion = isIP(ipAddress)
  if (!ipVersion) return false

  const cidr = parseIpCidr(ruleValue)
  if (!cidr) return ipAddress === ruleValue
  if (cidr.version !== ipVersion) return false

  const totalBits = cidr.version === 4 ? 32 : 128
  const ruleIp = ipToBigInt(cidr.ip, cidr.version)
  const requestIp = ipToBigInt(ipAddress, cidr.version)
  if (ruleIp === null || requestIp === null) return false
  if (cidr.prefix === 0) return true

  const shift = BigInt(totalBits - cidr.prefix)
  return ruleIp >> shift === requestIp >> shift
}

export function normalizeConnectionAccessRule(input: ConnectionAccessRuleInput) {
  const value = input.value.trim()
  const note = input.note?.trim() || null
  const enabled = input.enabled ?? true

  if (input.targetType === "country") {
    const country = value.toUpperCase()
    if (!/^[A-Z0-9]{2}$/.test(country)) throw new Error("國家代碼需為 2 碼，例如 TW、JP、US")
    return { ...input, value: country, note, enabled }
  }

  if (input.targetType === "asn") {
    return { ...input, value: normalizeAsnRuleValue(value), note, enabled }
  }

  return { ...input, value: normalizeIpRuleValue(value), note, enabled }
}

function ruleMatches(rule: { targetType: string; value: string }, identity: ConnectionIdentity) {
  if (rule.targetType === "country")
    return identity.ipCountry?.toUpperCase() === rule.value.toUpperCase()
  if (rule.targetType === "ip") return ipRuleMatches(rule.value, identity.ipAddress)
  if (rule.targetType === "asn") {
    const ruleAsn = normalizeAsn(rule.value)
    const identityAsn = normalizeAsn(identity.ipAsn ?? null)
    return Boolean(ruleAsn && identityAsn && ruleAsn === identityAsn)
  }
  return false
}

/**
 * Every rule type depends on IP-derived data: IP/CIDR rules compare the
 * request IP, country rules come from CF headers, ASN rules from an ipinfo
 * lookup. When the client IP cannot be determined (TRUSTED_PROXY_MODE=none,
 * or a direct origin hit in cloudflare mode), none of them can be evaluated
 * reliably, so any non-empty rule set requires a client IP.
 */
export function connectionAccessRequiresClientIp(rules: { targetType: string }[]) {
  return rules.length > 0
}

function describeRuleTarget(rule: { targetType: string; value: string }) {
  if (rule.targetType === "country") return `國家 ${rule.value}`
  if (rule.targetType === "asn") return `ASN ${rule.value}`
  return `IP ${rule.value}`
}

export async function evaluateConnectionAccess(identity: ConnectionIdentity) {
  const rules = await prisma.connectionAccessRule.findMany({ where: { enabled: true } })

  // Fail closed: when the client IP is unknown, no rule type can be evaluated
  // reliably (IP rules have nothing to compare, country/ASN data is absent) —
  // neither block rules nor allow-list matching can be trusted, so reject
  // rather than silently skip.
  if (!identity.ipAddress && rules.length > 0) {
    return {
      allowed: false,
      reason:
        "無法識別此連線的來源 IP，無法套用連線來源規則，請檢查 TRUSTED_PROXY_MODE 與反向代理設定",
      rule: null
    }
  }

  const blockRule = rules.find((rule) => rule.action === "block" && ruleMatches(rule, identity))
  if (blockRule) {
    return {
      allowed: false,
      reason: blockRule.note || `此連線來源符合封鎖規則：${describeRuleTarget(blockRule)}`,
      rule: blockRule
    }
  }

  const allowRules = rules.filter((rule) => rule.action === "allow")
  if (allowRules.length > 0) {
    const allowRule = allowRules.find((rule) => ruleMatches(rule, identity))
    if (!allowRule) return { allowed: false, reason: "此連線來源不在允許清單內", rule: null }
  }

  return { allowed: true, reason: null, rule: null }
}

export async function getConnectionIdentity(
  headers: Headers,
  path?: string | null
): Promise<ConnectionIdentity> {
  const clientIp = getClientIpMetadata(headers)
  const ipinfo = await lookupIpinfo(clientIp.ipAddress)
  return {
    ipAddress: clientIp.ipAddress,
    ipCountry: clientIp.ipCountry ?? ipinfo.ipCountry ?? null,
    ipCountryName: ipinfo.ipCountryName ?? null,
    ipAsn: ipinfo.ipAsn ?? null,
    ipAsnName: ipinfo.ipAsnName ?? null,
    userAgent: headers.get("user-agent"),
    path: path ?? null
  }
}

// 被封鎖的來源不需登入就能重複觸發封鎖，而稽核紀錄會保留兩年；若每次請求都寫一筆，
// 被擋下的來源（或刻意重送的人）可以無限灌大稽核表。因此：
// - 同一來源命中同一條規則，每分鐘只留一筆（足以證明「誰、何時、被哪條規則擋下」）。
//   IPv6 以 /64 視為同一來源，在自己的網段內輪替位址不會變成新的來源。
// - 另設全站每分鐘上限，來源 IP 無法信任（可被偽造成大量不同來源）時仍然有界。
// 使用獨立的限流器，避免外部流量塞滿點名限流的 key 表；全站上限也另用一個，
// 來源 key 表被塞滿時全站計數不受影響。
const BLOCK_AUDIT_PER_SOURCE = { limit: 1, windowMs: 60_000 }
const BLOCK_AUDIT_GLOBAL = { limit: 300, windowMs: 60_000 }
const blockAuditSourceLimiter = createRateLimiter(5_000)
const blockAuditGlobalLimiter = createRateLimiter(1)
const blockAuditNoticeLimiter = createRateLimiter(2)

// 僅供測試重置狀態，正式流程不應呼叫。
export function resetConnectionBlockAuditThrottle() {
  blockAuditSourceLimiter.reset()
  blockAuditGlobalLimiter.reset()
  blockAuditNoticeLimiter.reset()
}

function shouldRecordBlockAudit(
  identity: ConnectionIdentity,
  result: Awaited<ReturnType<typeof evaluateConnectionAccess>>
) {
  const sourceKey = `${sourceNetworkKey(identity.ipAddress)}:${result.rule?.id ?? "no-rule"}`
  // 先以 peek 查詢來源層：全站上限拒絕時，不會連帶耗掉這個來源本分鐘唯一的額度。
  const sourceState = blockAuditSourceLimiter.peek(sourceKey, BLOCK_AUDIT_PER_SOURCE)
  // 同一來源本分鐘已留過紀錄：預期中的去重，不需要告警。
  if (sourceState === "limited") return false

  const suppressedBy =
    sourceState === "full"
      ? "source_table_full"
      : blockAuditGlobalLimiter.check("global", BLOCK_AUDIT_GLOBAL).allowed
        ? null
        : "global_limit"
  if (suppressedBy) {
    // 這裡略過的是「本來應該留下」的稽核紀錄，必須在檔案日誌留痕，管理員才知道
    // 這段時間的封鎖稽核並不完整。每個原因每分鐘只記一行，附上第一筆被略過的來源。
    if (blockAuditNoticeLimiter.check(suppressedBy, { limit: 1, windowMs: 60_000 }).allowed) {
      logger.warn("connection_block_audit_throttled", {
        suppressedBy,
        globalLimit: BLOCK_AUDIT_GLOBAL.limit,
        windowSeconds: BLOCK_AUDIT_GLOBAL.windowMs / 1000,
        ipAddress: identity.ipAddress,
        path: identity.path ?? null,
        ruleId: result.rule?.id ?? null,
        reason: result.reason
      })
    }
    return false
  }
  blockAuditSourceLimiter.check(sourceKey, BLOCK_AUDIT_PER_SOURCE)
  return true
}

export async function recordConnectionAccessBlock(
  identity: ConnectionIdentity,
  result: Awaited<ReturnType<typeof evaluateConnectionAccess>>
) {
  if (result.allowed) return
  if (!shouldRecordBlockAudit(identity, result)) return
  // 已封鎖的請求本身沒有異動可回滾，因此重試後仍失敗時留下告警，不讓封鎖流程中斷。
  await writeAuditLogBestEffort({
    eventType: "connection_access_block",
    actorId: null,
    actorEmail: "system",
    target: {
      ipAddress: identity.ipAddress,
      ipCountry: identity.ipCountry,
      ipCountryName: identity.ipCountryName ?? null,
      ipAsn: identity.ipAsn ?? null,
      ipAsnName: identity.ipAsnName ?? null,
      userAgent: identity.userAgent ?? null,
      path: identity.path ?? null,
      matchedRule: result.rule
        ? {
            id: result.rule.id,
            action: result.rule.action,
            targetType: result.rule.targetType,
            value: result.rule.value,
            note: result.rule.note
          }
        : null
    },
    reason: result.reason
  })
}

export async function checkConnectionAccess(headers: Headers, path?: string | null) {
  const identity = await getConnectionIdentity(headers, path)
  const result = await evaluateConnectionAccess(identity)
  if (!result.allowed) await recordConnectionAccessBlock(identity, result)
  return { identity, ...result }
}
