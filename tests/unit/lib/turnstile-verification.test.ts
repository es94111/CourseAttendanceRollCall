import { describe, expect, it } from "vitest"
import {
  buildTurnstileVerificationProof,
  claimTurnstileWidgetToken,
  consumeTurnstileVerification,
  issueTurnstileVerification,
  parseTurnstileVerificationProof,
  purgeExpiredTurnstileVerifications,
  TURNSTILE_VERIFICATION_IDENTIFIER,
  TURNSTILE_WIDGET_TOKEN_IDENTIFIER
} from "@/lib/turnstile-verification"

// 單次驗證紀錄（A-B1）：以記憶體假 DB 隔離，驗證簽名、效期與單次作廢。

type Row = { identifier: string; token: string; expires: Date }

function fakeClient() {
  const rows = new Map<string, Row>()
  return {
    rows,
    client: {
      verificationToken: {
        create: async ({ data }: { data: Row }) => {
          rows.set(`${data.identifier}:${data.token}`, data)
          return data
        },
        deleteMany: async ({
          where
        }: {
          where: { identifier: string; token?: string; expires?: { gt: Date } | { lt: Date } }
        }) => {
          let count = 0
          for (const [key, row] of [...rows]) {
            if (row.identifier !== where.identifier) continue
            if (where.token !== undefined && row.token !== where.token) continue
            if (where.expires && "gt" in where.expires && !(row.expires > where.expires.gt))
              continue
            if (where.expires && "lt" in where.expires && !(row.expires < where.expires.lt))
              continue
            rows.delete(key)
            count += 1
          }
          return { count }
        }
      }
    }
  }
}

describe("turnstile verification proof", () => {
  it("issues a proof that consumes exactly once", async () => {
    const { client, rows } = fakeClient()
    const issued = await issueTurnstileVerification(client)
    expect(rows.size).toBe(1)
    const [row] = [...rows.values()]
    expect(row?.identifier).toBe(TURNSTILE_VERIFICATION_IDENTIFIER)
    // DB 只存 nonce 的 SHA-256，不存 cookie 值的原文。
    expect(issued.cookieValue).not.toContain(row?.token ?? "no-such-token")
    expect(await consumeTurnstileVerification(issued.cookieValue, client)).toBe(true)
    expect(rows.size).toBe(0)
    // 同一 cookie 值第二次驗證：紀錄已作廢，拒絕。
    expect(await consumeTurnstileVerification(issued.cookieValue, client)).toBe(false)
  })

  it("rejects a tampered signature", async () => {
    const { client } = fakeClient()
    const issued = await issueTurnstileVerification(client)
    // 確實翻轉最後一個字元：直接改成 "0" 在簽名尾字元本來就是 "0" 時
    // 等於沒改，測試會偶發失敗。
    const last = issued.cookieValue.slice(-1)
    const tampered = `${issued.cookieValue.slice(0, -1)}${last === "0" ? "1" : "0"}`
    expect(await consumeTurnstileVerification(tampered, client)).toBe(false)
  })

  it("rejects an expired proof", async () => {
    const { client } = fakeClient()
    const issued = await issueTurnstileVerification(client, 1_000)
    expect(parseTurnstileVerificationProof(issued.cookieValue, 1_000 + 5 * 60 * 1000 + 1)).toBe(
      null
    )
    expect(
      await consumeTurnstileVerification(issued.cookieValue, client, 1_000 + 5 * 60 * 1000 + 1)
    ).toBe(false)
  })

  it("rejects a proof whose record was never issued", async () => {
    const { client } = fakeClient()
    const proof = buildTurnstileVerificationProof("some-nonce", Date.now() + 60_000)
    expect(await consumeTurnstileVerification(proof, client)).toBe(false)
  })

  it("purges expired records", async () => {
    const { client, rows } = fakeClient()
    await issueTurnstileVerification(client, 1_000)
    await issueTurnstileVerification(client, 1_000)
    expect(rows.size).toBe(2)
    await purgeExpiredTurnstileVerifications(client, 1_000 + 6 * 60 * 1000)
    expect(rows.size).toBe(0)
  })
})

describe("turnstile widget token claim (A Low-1)", () => {
  // 唯一約束由 DB 強制：假客戶端重複寫入同一 identifier＋token 時拋 P2002。
  function uniqueFakeClient() {
    const { client, rows } = fakeClient()
    const uniqueCreate = async ({ data }: { data: Row }) => {
      const key = `${data.identifier}:${data.token}`
      if (rows.has(key)) {
        throw Object.assign(new Error("unique"), { code: "P2002" })
      }
      return client.verificationToken.create({ data })
    }
    return {
      rows,
      client: { verificationToken: { ...client.verificationToken, create: uniqueCreate } }
    }
  }

  it("allows the first claim and rejects a replay of the same widget token", async () => {
    const { client, rows } = uniqueFakeClient()
    expect(await claimTurnstileWidgetToken("widget-token", client)).toBe(true)
    expect(await claimTurnstileWidgetToken("widget-token", client)).toBe(false)
    expect(await claimTurnstileWidgetToken("other-widget-token", client)).toBe(true)
    // 只存 token 指紋，不存 token 原文。
    expect([...rows.values()].every((row) => row.token !== "widget-token")).toBe(true)
    expect(
      [...rows.values()].filter((row) => row.identifier === TURNSTILE_WIDGET_TOKEN_IDENTIFIER)
    ).toHaveLength(2)
  })

  it("purges expired widget token claims together with verification records", async () => {
    const { client, rows } = fakeClient()
    await claimTurnstileWidgetToken("widget-token", client, 1_000)
    await issueTurnstileVerification(client, 1_000)
    expect(rows.size).toBe(2)
    await purgeExpiredTurnstileVerifications(client, 1_000 + 6 * 60 * 1000)
    expect(rows.size).toBe(0)
  })
})
