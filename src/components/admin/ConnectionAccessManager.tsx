"use client"

import { useMemo, useState, useTransition } from "react"
import { usePreferences } from "@/components/shared/PreferencesProvider"
import { useToast } from "@/components/shared/ToastProvider"

type RuleAction = "allow" | "block"
type RuleTargetType = "country" | "ip" | "asn"

interface ConnectionAccessRule {
  id?: string
  action: RuleAction
  targetType: RuleTargetType
  value: string
  note?: string | null
  enabled: boolean
}

function rulesToText(
  rules: ConnectionAccessRule[],
  action: RuleAction,
  targetType: RuleTargetType
) {
  return rules
    .filter((rule) => rule.enabled && rule.action === action && rule.targetType === targetType)
    .map((rule) => rule.value)
    .join("\n")
}

function lines(value: string) {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

function toRules(
  value: string,
  action: RuleAction,
  targetType: RuleTargetType
): ConnectionAccessRule[] {
  return lines(value).map((item) => ({ action, targetType, value: item, enabled: true }))
}

export function ConnectionAccessManager({
  initialRules,
  initialIpShareLimit
}: {
  initialRules: ConnectionAccessRule[]
  initialIpShareLimit: number
}) {
  const { showToast } = useToast()
  const { t, apiErrorMessage } = usePreferences()
  const [allowCountries, setAllowCountries] = useState(
    rulesToText(initialRules, "allow", "country")
  )
  const [allowIps, setAllowIps] = useState(rulesToText(initialRules, "allow", "ip"))
  const [allowAsns, setAllowAsns] = useState(rulesToText(initialRules, "allow", "asn"))
  const [blockCountries, setBlockCountries] = useState(
    rulesToText(initialRules, "block", "country")
  )
  const [blockIps, setBlockIps] = useState(rulesToText(initialRules, "block", "ip"))
  const [blockAsns, setBlockAsns] = useState(rulesToText(initialRules, "block", "asn"))
  const [error, setError] = useState("")
  const [isPending, startTransition] = useTransition()

  const previewRules = useMemo(
    () => [
      ...toRules(blockCountries, "block", "country"),
      ...toRules(blockIps, "block", "ip"),
      ...toRules(blockAsns, "block", "asn"),
      ...toRules(allowCountries, "allow", "country"),
      ...toRules(allowIps, "allow", "ip"),
      ...toRules(allowAsns, "allow", "asn")
    ],
    [allowAsns, allowCountries, allowIps, blockAsns, blockCountries, blockIps]
  )

  async function save() {
    setError("")
    const response = await fetch("/api/connection-access", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rules: previewRules })
    })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) {
      setError(apiErrorMessage(body, "儲存連線規則失敗", "Failed to save the connection rules"))
      return
    }
    startTransition(() => {
      showToast(t("連線規則已更新", "Connection rules updated"), "success")
    })
  }

  return (
    <>
      <section className="panel">
        <h2>{t("規則邏輯", "How rules work")}</h2>
        <p className="text-muted">
          {t(
            "封鎖規則優先套用；若允許清單有任何項目，只有符合允許國家、允許 IP 或允許 ASN 的學生可完成點名。",
            "Block rules are applied first. If the allow list has any entries, only students matching an allowed country, IP or ASN can check in."
          )}
        </p>
        <p className="text-muted">
          {t(
            "ASN 需設定 IPINFO_TOKEN 才能辨識；格式為 ",
            "ASN detection requires IPINFO_TOKEN. The format is "
          )}
          <code>AS</code>
          {t(
            " + 數字（例如 AS15169 代表 Google）。",
            " + a number (for example, AS15169 is Google)."
          )}
        </p>
        {error && <p style={{ color: "var(--color-error-text)" }}>{error}</p>}
      </section>

      <section className="panel">
        <h2>{t("封鎖清單", "Block list")}</h2>
        <div className="detail-grid">
          <div>
            <div className="field">
              <label htmlFor="block-countries">{t("封鎖國家代碼", "Blocked country codes")}</label>
              <textarea
                rows={8}
                id="block-countries"
                placeholder={"CN\nRU"}
                value={blockCountries}
                onChange={(event) => setBlockCountries(event.target.value)}
              />
              <span className="hint">
                {t("每行一個 2 碼國家代碼。", "One 2-letter country code per line.")}
              </span>
            </div>
          </div>
          <div>
            <div className="field">
              <label htmlFor="block-ips">{t("封鎖 IP", "Blocked IPs")}</label>
              <textarea
                rows={8}
                id="block-ips"
                placeholder={"203.0.113.10\n173.245.48.0/20\n2001:db8::1"}
                value={blockIps}
                onChange={(event) => setBlockIps(event.target.value)}
              />
              <span className="hint">
                {t("每行一個 IPv4、IPv6 或 CIDR 網段。", "One IPv4, IPv6 or CIDR range per line.")}
              </span>
            </div>
          </div>
          <div>
            <div className="field">
              <label htmlFor="block-asns">{t("封鎖 ASN", "Blocked ASNs")}</label>
              <textarea
                rows={8}
                id="block-asns"
                placeholder={"AS13335\nAS15169"}
                value={blockAsns}
                onChange={(event) => setBlockAsns(event.target.value)}
              />
              <span className="hint">
                {t(
                  "每行一個 ASN，可填 AS15169 或 15169。",
                  "One ASN per line, as AS15169 or 15169."
                )}
              </span>
            </div>
          </div>
        </div>
      </section>

      <section className="panel">
        <h2>{t("允許清單", "Allow list")}</h2>
        <div className="detail-grid">
          <div>
            <div className="field">
              <label htmlFor="allow-countries">{t("允許國家代碼", "Allowed country codes")}</label>
              <textarea
                rows={8}
                id="allow-countries"
                placeholder={"TW\nJP"}
                value={allowCountries}
                onChange={(event) => setAllowCountries(event.target.value)}
              />
              <span className="hint">
                {t("留空表示不限制國家。", "Leave blank to allow any country.")}
              </span>
            </div>
          </div>
          <div>
            <div className="field">
              <label htmlFor="allow-ips">{t("允許 IP", "Allowed IPs")}</label>
              <textarea
                rows={8}
                id="allow-ips"
                placeholder={"198.51.100.8\n103.21.244.0/22\n2001:db8::2"}
                value={allowIps}
                onChange={(event) => setAllowIps(event.target.value)}
              />
              <span className="hint">
                {t(
                  "可填 IPv4、IPv6 或 CIDR；留空表示不限制 IP。",
                  "IPv4, IPv6 or CIDR. Leave blank to allow any IP."
                )}
              </span>
            </div>
          </div>
          <div>
            <div className="field">
              <label htmlFor="allow-asns">{t("允許 ASN", "Allowed ASNs")}</label>
              <textarea
                rows={8}
                id="allow-asns"
                placeholder={"AS3462\nAS9924"}
                value={allowAsns}
                onChange={(event) => setAllowAsns(event.target.value)}
              />
              <span className="hint">
                {t("留空表示不限制 ASN。", "Leave blank to allow any ASN.")}
              </span>
            </div>
          </div>
        </div>
      </section>

      <section className="panel">
        <div className="toolbar">
          <div>
            <h2>{t("目前設定", "Current settings")}</h2>
            <p className="text-muted">
              {t(
                `將儲存 ${previewRules.length} 筆啟用規則。`,
                `${previewRules.length} enabled rules will be saved.`
              )}
            </p>
          </div>
          <button className="btn" type="button" disabled={isPending} onClick={save}>
            {t("儲存規則", "Save rules")}
          </button>
        </div>
      </section>

      <IpShareLimitForm initialValue={initialIpShareLimit} />
    </>
  )
}

function IpShareLimitForm({ initialValue }: { initialValue: number }) {
  const { showToast } = useToast()
  const { t, apiErrorMessage } = usePreferences()
  const [value, setValue] = useState(String(initialValue))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")

  async function save() {
    setError("")
    const parsed = Number(value)
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 1000) {
      setError(
        t(
          "請輸入 0 ~ 1000 的整數（0 表示關閉此防線）",
          "Enter a whole number from 0 to 1000 (0 turns this protection off)"
        )
      )
      return
    }
    setSaving(true)
    try {
      const response = await fetch("/api/system-settings/ip-share-limit", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: parsed })
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) {
        setError(apiErrorMessage(body, "儲存失敗", "Failed to save"))
        return
      }
      setValue(String(body.value))
      showToast(t("已儲存同 IP 簽到上限", "Same-IP check-in limit saved"), "success")
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="panel">
      <h2>{t("同 IP 簽到上限", "Same-IP check-in limit")}</h2>
      <p className="text-muted">
        {t(
          "同一場點名 Session 內，當一個 IP 已為 N 位「不同」學生完成簽到後，後續來自同 IP 的點名請求將被拒絕（HTTP 429），可防止學生把 QR 連結轉發給他人代簽。",
          "Within one roll-call session, once an IP has checked in N different students, further check-ins from that IP are rejected (HTTP 429). This stops students from forwarding the QR link to check in for others."
        )}
      </p>
      <p className="text-muted">
        {t("設為 ", "Set it to ")}
        <strong>0</strong>
        {t(
          " 表示關閉此防線（預設）。若多數學生使用行動數據（IP 不重疊），可設 3~5；若教室共用 Wi-Fi NAT 出口同 IP，請依實際同時上線人數調高，否則會誤殺正常學生。",
          " to turn this protection off (default). If most students use mobile data (different IPs), 3–5 works. If the classroom shares one Wi-Fi NAT IP, raise it to the number of students online at once, or legitimate students will be blocked."
        )}
      </p>
      <div className="field" style={{ maxWidth: 240 }}>
        <label htmlFor="ip-share-limit">{t("同 IP 簽到上限", "Same-IP check-in limit")}</label>
        <input
          id="ip-share-limit"
          type="number"
          min={0}
          max={1000}
          step={1}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
        <span className="hint">{t("0 ~ 1000；0 = 關閉。", "0–1000; 0 = off.")}</span>
      </div>
      {error && <p style={{ color: "var(--color-error-text)" }}>{error}</p>}
      <div className="toolbar" style={{ marginTop: 12 }}>
        <button className="btn" type="button" disabled={saving} onClick={save}>
          {t("儲存", "Save")}
        </button>
      </div>
    </section>
  )
}
