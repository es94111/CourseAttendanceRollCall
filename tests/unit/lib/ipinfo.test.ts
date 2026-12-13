import { afterEach, describe, expect, it, vi } from "vitest"
import { lookupIpinfo, normalizeAsn, parseIpinfoLiteResponse, resetIpinfoCache } from "@/lib/ipinfo"

describe("parseIpinfoLiteResponse", () => {
  it("extracts country and ASN from IPinfo Lite", () => {
    expect(
      parseIpinfoLiteResponse({
        country_code: "us",
        country: "United States",
        asn: "AS15169",
        as_name: "Google LLC"
      })
    ).toEqual({
      ipCountry: "US",
      ipCountryName: "United States",
      ipAsn: "AS15169",
      ipAsnName: "Google LLC"
    })
  })

  it("returns nulls when fields are missing", () => {
    expect(parseIpinfoLiteResponse({})).toEqual({
      ipCountry: null,
      ipCountryName: null,
      ipAsn: null,
      ipAsnName: null
    })
  })
})

describe("normalizeAsn", () => {
  it("accepts both AS-prefixed and numeric input", () => {
    expect(normalizeAsn("AS15169")).toBe("AS15169")
    expect(normalizeAsn("as15169")).toBe("AS15169")
    expect(normalizeAsn(" 15169 ")).toBe("AS15169")
  })

  it("rejects malformed values", () => {
    expect(normalizeAsn("")).toBeNull()
    expect(normalizeAsn("AS")).toBeNull()
    expect(normalizeAsn("ASabc")).toBeNull()
    expect(normalizeAsn("12.3")).toBeNull()
  })
})

describe("lookupIpinfo", () => {
  const originalToken = process.env.IPINFO_TOKEN

  afterEach(() => {
    process.env.IPINFO_TOKEN = originalToken
    vi.unstubAllGlobals()
    resetIpinfoCache()
  })

  it("uses the IPinfo Lite endpoint with bearer token authentication", async () => {
    process.env.IPINFO_TOKEN = "test-token"
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ country_code: "jp", country: "Japan", asn: "AS2516", as_name: "KDDI" })
    }))
    vi.stubGlobal("fetch", fetchMock)

    await expect(lookupIpinfo("203.0.113.10")).resolves.toEqual({
      ipCountry: "JP",
      ipCountryName: "Japan",
      ipAsn: "AS2516",
      ipAsnName: "KDDI"
    })
    expect(fetchMock).toHaveBeenCalledWith("https://api.ipinfo.io/lite/203.0.113.10", {
      headers: { Authorization: "Bearer test-token" },
      // 帶 token 的請求不得跟隨重新導向（B Low-3）。
      redirect: "error",
      cache: "no-store",
      // 對外查詢必須帶逾時，IPinfo 無回應時不可讓請求一直等待。
      signal: expect.any(AbortSignal)
    })
  })

  it("caches a successful lookup so repeated requests from one IP hit IPinfo once", async () => {
    process.env.IPINFO_TOKEN = "test-token"
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ country_code: "tw", country: "Taiwan", asn: "AS3462", as_name: "HiNet" })
    }))
    vi.stubGlobal("fetch", fetchMock)

    const first = await lookupIpinfo("203.0.113.20")
    const second = await lookupIpinfo("203.0.113.20")
    expect(second).toEqual(first)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // 不同 IP 各自查詢，不會共用結果。
    await lookupIpinfo("203.0.113.21")
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("does not cache failures, so a transient IPinfo error is retried", async () => {
    process.env.IPINFO_TOKEN = "test-token"
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, json: async () => ({}) })
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ country_code: "jp", country: "Japan" })
      })
    vi.stubGlobal("fetch", fetchMock)

    await expect(lookupIpinfo("203.0.113.30")).resolves.toMatchObject({ ipCountry: null })
    await expect(lookupIpinfo("203.0.113.30")).resolves.toMatchObject({ ipCountry: null })
    await expect(lookupIpinfo("203.0.113.30")).resolves.toMatchObject({ ipCountry: "JP" })
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it("does not call IPinfo when token is missing", async () => {
    delete process.env.IPINFO_TOKEN
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)

    await expect(lookupIpinfo("203.0.113.10")).resolves.toEqual({
      ipCountry: null,
      ipCountryName: null,
      ipAsn: null,
      ipAsnName: null
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
