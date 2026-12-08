import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { formatIpLocation, getClientIpMetadata, sourceNetworkKey } from "@/lib/request-ip"

describe("getClientIpMetadata", () => {
  beforeEach(() => {
    vi.unstubAllEnvs()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  describe("cloudflare mode (default)", () => {
    it("trusts Cloudflare visitor headers when present", () => {
      const headers = new Headers({
        "cf-connecting-ip": "203.0.113.10",
        "cf-ipcountry": "tw",
        "x-forwarded-for": "249.34.226.81, 172.70.1.2"
      })

      expect(getClientIpMetadata(headers)).toEqual({
        ipAddress: "203.0.113.10",
        ipCountry: "TW"
      })
    })

    it("ignores non-IP values in cf-connecting-ip to defuse spoofing", () => {
      const headers = new Headers({
        "cf-connecting-ip": "not-an-ip",
        "x-forwarded-for": "198.51.100.8, 172.70.1.2"
      })

      // No trustworthy source: the forged x-forwarded-for must not be used.
      expect(getClientIpMetadata(headers)).toEqual({
        ipAddress: null,
        ipCountry: null
      })
    })

    it("does not fall back to x-forwarded-for when the CF header is missing", () => {
      const headers = new Headers({
        "x-forwarded-for": "198.51.100.8, 172.70.1.2"
      })

      // A direct hit on the origin bypasses Cloudflare; x-forwarded-for is
      // attacker-controllable there, so treating it as the client IP would
      // let requests forge their way past IP/country block rules.
      expect(getClientIpMetadata(headers)).toEqual({
        ipAddress: null,
        ipCountry: null
      })
    })
  })

  describe("forwarded mode", () => {
    it("ignores Cloudflare headers and only takes rightmost x-forwarded-for", () => {
      vi.stubEnv("TRUSTED_PROXY_MODE", "forwarded")
      const headers = new Headers({
        "cf-connecting-ip": "203.0.113.10",
        "cf-ipcountry": "TW",
        "x-forwarded-for": "198.51.100.8, 192.0.2.5"
      })

      expect(getClientIpMetadata(headers)).toEqual({
        ipAddress: "192.0.2.5",
        ipCountry: null
      })
    })

    it("returns nulls when no valid forwarded IP exists", () => {
      vi.stubEnv("TRUSTED_PROXY_MODE", "forwarded")
      const headers = new Headers({ "cf-connecting-ip": "203.0.113.10" })
      expect(getClientIpMetadata(headers)).toEqual({ ipAddress: null, ipCountry: null })
    })
  })

  describe("none mode", () => {
    it("returns nulls regardless of forwarded headers", () => {
      vi.stubEnv("TRUSTED_PROXY_MODE", "none")
      const headers = new Headers({
        "cf-connecting-ip": "203.0.113.10",
        "x-forwarded-for": "198.51.100.8"
      })
      expect(getClientIpMetadata(headers)).toEqual({ ipAddress: null, ipCountry: null })
    })
  })
})

describe("formatIpLocation", () => {
  it("formats Cloudflare special country codes", () => {
    expect(formatIpLocation("XX")).toBe("未知地區")
    expect(formatIpLocation("T1")).toBe("Tor 網路")
    expect(formatIpLocation("JP", "Japan")).toBe("Japan (JP)")
  })
})

describe("sourceNetworkKey", () => {
  it("keeps IPv4 addresses as individual sources", () => {
    expect(sourceNetworkKey("203.0.113.10")).toBe("203.0.113.10")
    expect(sourceNetworkKey("203.0.113.11")).not.toBe(sourceNetworkKey("203.0.113.10"))
  })

  it("groups IPv6 addresses by /64 so rotating inside one allocation is one source", () => {
    const key = sourceNetworkKey("2001:db8:abcd:12::1")
    expect(key).toBe("2001:db8:abcd:12::/64")
    expect(sourceNetworkKey("2001:0DB8:ABCD:0012:ffff:ffff:ffff:ffff")).toBe(key)
    expect(sourceNetworkKey("2001:db8:abcd:12:1:2:3:4")).toBe(key)
    // 不同的 /64 仍是不同來源。
    expect(sourceNetworkKey("2001:db8:abcd:13::1")).not.toBe(key)
  })

  it("does not merge prefixes whose addresses embed distinct IPv4 hosts", () => {
    // NAT64（64:ff9b::/96）與 ::/64 底下的每個位址是不同主機，不能整段當成一個來源。
    expect(sourceNetworkKey("64:ff9b::203.0.113.10")).toBe("64:ff9b:0:0:0:0:cb00:710a")
    expect(sourceNetworkKey("64:ff9b::198.51.100.7")).not.toBe(
      sourceNetworkKey("64:ff9b::203.0.113.10")
    )
    expect(sourceNetworkKey("::203.0.113.10")).not.toBe(sourceNetworkKey("::198.51.100.7"))
    expect(sourceNetworkKey("::1")).toBe("0:0:0:0:0:0:0:1")
    expect(sourceNetworkKey("::1")).not.toBe(sourceNetworkKey("::"))
  })

  it("treats IPv4-mapped IPv6 as the IPv4 address instead of one shared prefix", () => {
    expect(sourceNetworkKey("::ffff:203.0.113.10")).toBe("203.0.113.10")
    expect(sourceNetworkKey("::ffff:cb00:710a")).toBe("203.0.113.10")
    expect(sourceNetworkKey("::ffff:203.0.113.11")).toBe("203.0.113.11")
  })

  it("uses one shared key when the source is unknown", () => {
    expect(sourceNetworkKey(null)).toBe("unknown")
    expect(sourceNetworkKey(undefined)).toBe("unknown")
    expect(sourceNetworkKey("")).toBe("unknown")
  })
})
