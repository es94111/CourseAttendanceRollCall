import { describe, expect, it } from "vitest"
import {
  buildTurnstileVerificationProof,
  consumeTurnstileVerification,
  issueTurnstileVerification,
  parseTurnstileVerificationProof,
  purgeExpiredTurnstileVerifications,
  TURNSTILE_VERIFICATION_IDENTIFIER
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
