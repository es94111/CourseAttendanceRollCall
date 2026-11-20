"use client"

import { useMemo, useState, useTransition } from "react"
import { usePreferences } from "@/components/shared/PreferencesProvider"
import { useToast } from "@/components/shared/ToastProvider"

interface AllowedDomain {
  domain: string
  note?: string | null
}

function domainsToText(domains: AllowedDomain[]) {
  return domains.map((item) => item.domain).join("\n")
}

function textToDomains(value: string): AllowedDomain[] {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^@/, ""))
    .filter(Boolean)
    .map((domain) => ({ domain }))
}

export function AllowedEmailDomainsManager({
  initialDomains,
  currentUserEmail
}: {
  initialDomains: AllowedDomain[]
  currentUserEmail: string | null
}) {
  const { showToast } = useToast()
  const { locale, t, apiErrorMessage } = usePreferences()
  const [text, setText] = useState(domainsToText(initialDomains))
  const [error, setError] = useState("")
  const [isPending, startTransition] = useTransition()

  const previewDomains = useMemo(() => textToDomains(text), [text])
  const currentDomain = useMemo(() => {
    const at = currentUserEmail?.lastIndexOf("@") ?? -1
    if (!currentUserEmail || at < 0) return null
    return currentUserEmail.slice(at + 1).toLowerCase()
  }, [currentUserEmail])

  const wouldLockOut =
    previewDomains.length > 0 &&
    (!currentDomain || !previewDomains.some((item) => item.domain.toLowerCase() === currentDomain))

  async function save() {
    setError("")
    const response = await fetch("/api/allowed-email-domains", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ domains: previewDomains })
    })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) {
      setError(apiErrorMessage(body, "儲存允許網域失敗", "Failed to save the allowed domains"))
      return
    }
    startTransition(() => {
      showToast(t("Google 登入網域已更新", "Google sign-in domains updated"), "success")
    })
  }

  return (
    <>
      <section className="panel">
        <h2>{t("規則邏輯", "How rules work")}</h2>
        <p className="text-muted">
          {t(
            "清單留空時不限制 Google 登入網域；填入任一網域後，僅該清單內網域的 Google 帳號可登入，其他 Email 在 OAuth 完成後會被伺服器拒絕。",
            "When the list is empty, any Google domain can sign in. Once you add a domain, only Google accounts from listed domains can sign in; other emails are rejected by the server after OAuth."
          )}
        </p>
        {locale === "en" ? (
          <p className="text-muted">
            With exactly one domain, sign-in automatically passes Google's <code>hd</code>{" "}
            parameter, which only works for <strong>Google Workspace domains</strong>: the account
            picker shows only accounts from that domain, the consent screen uses that Workspace's
            branding, and accounts from other domains are blocked (but it{" "}
            <strong>
              does not pre-fill @{previewDomains[0]?.domain ?? "domain"} in the email field
            </strong>
            ; Google OAuth has no such feature). With several domains, <code>hd</code> is not sent
            (so other valid domains are not blocked), but the server still enforces the list.
          </p>
        ) : (
          <p className="text-muted">
            清單恰好 1 個網域時，登入會自動帶入 Google 的 <code>hd</code> 參數， 只對{" "}
            <strong>Google Workspace 網域</strong>有效：帳號選擇器只顯示該網域的帳號、
            同意畫面套用該 Workspace 的 branding，並擋下非該網域的帳號（但
            <strong>不會把 @{previewDomains[0]?.domain ?? "domain"} 自動填到 email 輸入框</strong>
            ，Google OAuth 並沒有提供這個功能）。多網域時不帶 <code>hd</code>
            （避免把其他合法網域擋掉），但伺服器端仍會強制驗證。
          </p>
        )}
        {error && <p style={{ color: "var(--color-error-text)" }}>{error}</p>}
      </section>

      <section className="panel">
        <h2>{t("允許登入網域", "Allowed sign-in domains")}</h2>
        <div className="field">
          <label htmlFor="allowed-domains">{t("網域清單", "Domain list")}</label>
          <textarea
            id="allowed-domains"
            rows={10}
            placeholder={"school.edu\nalumni.school.edu"}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <span className="hint">
            {t(
              "每行一個網域，不需 @，例如 school.edu。",
              "One domain per line, without @, e.g. school.edu."
            )}
          </span>
        </div>
        {wouldLockOut && (
          <p style={{ color: "var(--color-error-text)", marginTop: 8 }}>
            {t(
              `目前清單不包含你登入的 Email 網域（${currentDomain ?? "未知"}），儲存後將無法重新登入。請先把自己的網域加入，或清空清單。`,
              `The list does not include your sign-in email domain (${currentDomain ?? "unknown"}), so you could not sign in again after saving. Add your own domain first or clear the list.`
            )}
          </p>
        )}
      </section>

      <section className="panel">
        <div className="toolbar">
          <div>
            <h2>{t("目前設定", "Current settings")}</h2>
            <p className="text-muted">
              {previewDomains.length === 0
                ? t("將儲存 0 個網域（不限制）。", "0 domains will be saved (no restriction).")
                : t(
                    `將儲存 ${previewDomains.length} 個網域。`,
                    `${previewDomains.length} domains will be saved.`
                  )}
            </p>
          </div>
          <button className="btn" type="button" disabled={isPending || wouldLockOut} onClick={save}>
            {t("儲存網域", "Save domains")}
          </button>
        </div>
      </section>
    </>
  )
}
