"use client"

import Link from "next/link"
import { useSearchParams } from "next/navigation"
import Script from "next/script"
import { getSession, signIn } from "next-auth/react"
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { ErrorCodeBadge } from "@/components/shared/ErrorCodeBadge"
import { PreferenceControls } from "@/components/shared/PreferenceControls"
import { usePreferences } from "@/components/shared/PreferencesProvider"
import { SecureSignOutButton } from "@/components/shared/SecureSignOutButton"
import { CheckinCelebration } from "@/components/student/CheckinCelebration"
import { QRCodeRescanner } from "@/components/student/QRCodeRescanner"
import { localizeApiError, localizeServerMessage } from "@/lib/api-error-messages"
import { formatDateTimeForLocale, type Locale, type LocalizedText, localized } from "@/lib/i18n"
import { attendanceStatusLabel, isCheckedInAttendanceStatus } from "@/lib/status-label"
import { parseTokenSlot } from "@/lib/token-slot"

type TurnstileRenderOptions = {
  sitekey: string
  callback?: (token: string) => void
  "error-callback"?: () => void
  "expired-callback"?: () => void
  "timeout-callback"?: () => void
  theme?: "light" | "dark" | "auto"
  action?: string
  appearance?: "always" | "execute" | "interaction-only"
  retry?: "auto" | "never"
  "retry-interval"?: number
}

declare global {
  interface Window {
    turnstile?: {
      render: (container: HTMLElement, options: TurnstileRenderOptions) => string
      reset: (widgetId?: string) => void
      remove: (widgetId?: string) => void
      getResponse: (widgetId?: string) => string | undefined
    }
  }
}

type CheckinInfo = {
  courseName: string
  sessionStatus: string
  officialStartTime: string | null
  attendance: {
    status: string
    attendedAt: string | null
  } | null
}

function CheckinContent() {
  const params = useSearchParams()
  const token = params.get("token") ?? ""
  const sessionId = params.get("sessionId") ?? ""
  const validitySeconds = Math.max(5, Number(params.get("validitySeconds") ?? 15) || 15)
  const gracePeriodSeconds = Math.max(0, Number(params.get("gracePeriodSeconds") ?? 5) || 5)
  const slot = useMemo(() => parseTokenSlot(token, validitySeconds), [token, validitySeconds])
  // null = 倒數尚未就緒（SSR／水合前）。不得以 0 起始，否則首次渲染會被誤判為
  // 「已過期」，學生一打開頁面就看到誤導性的過期畫面。
  const [remaining, setRemaining] = useState<number | null>(null)
  const [acceptedRemaining, setAcceptedRemaining] = useState<number | null>(null)
  const { locale, theme, t } = usePreferences()
  // Turnstile（A-B1）：已設定時，登入前必須先在伺服器端驗證 widget token
  // 並取得單次驗證紀錄，否則 Auth.js signIn callback 會拒絕登入。
  // 未設定時維持 fail-closed：正式環境由伺服器端擋下，開發環境放行。
  const [turnstileEnabled, setTurnstileEnabled] = useState(false)
  const [turnstileSiteKey, setTurnstileSiteKey] = useState<string | null>(null)
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null)
  const [turnstileVerified, setTurnstileVerified] = useState(false)
  const turnstileContainerRef = useRef<HTMLDivElement>(null)
  const turnstileWidgetIdRef = useRef<string | null>(null)
  const turnstileTheme = theme === "system" ? "auto" : theme

  const resetTurnstileWidget = useCallback(() => {
    setTurnstileToken(null)
    setTurnstileVerified(false)
    if (turnstileWidgetIdRef.current && window.turnstile) {
      try {
        window.turnstile.reset(turnstileWidgetIdRef.current)
      } catch {
        // Cloudflare widget may already be torn down; safe to ignore.
      }
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void fetch("/api/auth/turnstile-verify")
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { enabled?: boolean; siteKey?: string | null } | null) => {
        if (cancelled || !data) return
        setTurnstileEnabled(Boolean(data.enabled))
        setTurnstileSiteKey(data.enabled ? (data.siteKey ?? null) : null)
      })
      .catch(() => {
        // 設定讀不到時不在前端擋登入：伺服器端的 signIn callback
        // 仍會 fail-closed，安全底線不在這裡。
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!turnstileSiteKey) return
    let cancelled = false
    const renderWidget = () => {
      if (
        cancelled ||
        turnstileWidgetIdRef.current ||
        !turnstileContainerRef.current ||
        !window.turnstile
      )
        return
      turnstileWidgetIdRef.current = window.turnstile.render(turnstileContainerRef.current, {
        sitekey: turnstileSiteKey,
        callback: (token: string) => {
          setTurnstileToken(token)
          setTurnstileVerified(false)
        },
        "error-callback": resetTurnstileWidget,
        "expired-callback": resetTurnstileWidget,
        action: "checkin",
        appearance: "always",
        retry: "auto",
        theme: turnstileTheme
      })
    }
    if (window.turnstile) {
      renderWidget()
    } else {
      const interval = window.setInterval(() => {
        if (window.turnstile) {
          window.clearInterval(interval)
          renderWidget()
        }
      }, 100)
      return () => {
        cancelled = true
        window.clearInterval(interval)
        // 主題切換重建 widget 時，舊 widget 的 token 與「已驗證」狀態
        // 一併作廢（C L4）：舊 token 是綁定舊 widget 的驗證結果，不得
        // 留著讓新 widget 未驗證就直接登入。
        setTurnstileToken(null)
        setTurnstileVerified(false)
        if (turnstileWidgetIdRef.current && window.turnstile) {
          try {
            window.turnstile.remove(turnstileWidgetIdRef.current)
          } catch {
            // ignore
          }
          turnstileWidgetIdRef.current = null
        }
      }
    }
    return () => {
      cancelled = true
      // 同上：widget 被移除（主題切換／卸載）時清掉舊 token 與已驗證狀態。
      setTurnstileToken(null)
      setTurnstileVerified(false)
      if (turnstileWidgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(turnstileWidgetIdRef.current)
        } catch {
          // ignore
        }
        turnstileWidgetIdRef.current = null
      }
    }
  }, [turnstileSiteKey, resetTurnstileWidget, turnstileTheme])
  // 結果同時保存中英文，切換語言時畫面會立即跟著更新。
  const [result, setResult] = useState<{
    // "notice"：已有一筆出席紀錄但狀態不是簽到出席（請假／缺席等），
    // 必須與 success 嚴格區分，不得顯示簽到成功的安心文案或慶祝動畫。
    kind: "info" | "success" | "error" | "notice"
    title: LocalizedText
    detail: LocalizedText
    // 來自伺服器 ErrorEvent 代碼（見 src/lib/error-codes.ts）；僅於伺服器實際
    // 回應錯誤時才有值，純前端判斷（例如 QR 參數不完整）不會有代碼可對應。
    code?: string
    // 依伺服器原始中文訊息判斷是否建議重新掃描（避免依賴已翻譯的文字）。
    suggestsRescan?: boolean
    // true 表示這是先前已完成的點名（非本次新簽到），畫面以安心確認
    // 呈現、不重播慶祝動畫；false/undefined 為本次剛完成的簽到。
    duplicate?: boolean
    // kind 為 "notice" 時的原始出席狀態（如 leave / absent），供狀態圖示
    // 依狀態選擇樣式；其餘 kind 不使用。
    recordStatus?: string
  } | null>(null)
  const [currentEmail, setCurrentEmail] = useState<string | null>(null)
  const [currentName, setCurrentName] = useState<string | null>(null)
  const [checkinInfo, setCheckinInfo] = useState<CheckinInfo | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [autoSubmitted, setAutoSubmitted] = useState(false)
  const [isScannerOpen, setIsScannerOpen] = useState(false)
  const statusRegionRef = useRef<HTMLElement>(null)

  // 簽到結果出現時把焦點移到狀態區，讓鍵盤與螢幕報讀器使用者立刻
  // 知道結果；實際播報內容由下方 sr-only 的 aria-live 區域負責。
  useEffect(() => {
    if (result?.kind === "success" || result?.kind === "error" || result?.kind === "notice") {
      statusRegionRef.current?.focus()
    }
  }, [result])
  // token 無法解析（slot === null）與倒數未就緒（remaining === null）都不算過期，
  // 前者屬於「資料不完整／無法辨識」，後者屬於「尚未就緒」，各自有獨立畫面。
  const expired = remaining !== null && remaining <= 0
  const hasCheckinParams = Boolean(token && sessionId)
  const completedAttendance = checkinInfo?.attendance ?? null
  const courseName = checkinInfo?.courseName || t("課程點名", "Roll call")

  useEffect(() => {
    const tick = () => {
      // slot 無法解析時保持 null（由「QR Code 內容無法辨識」畫面處理），
      // 不要倒數歸零被誤判成「已過期」。
      if (!slot) {
        setRemaining(null)
        setAcceptedRemaining(null)
        return
      }
      const expiresAt = slot.expiresAt.getTime()
      setRemaining(Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)))
      setAcceptedRemaining(
        Math.max(0, Math.ceil((expiresAt + gracePeriodSeconds * 1000 - Date.now()) / 1000))
      )
    }
    tick()
    const interval = setInterval(tick, 1000)
    return () => clearInterval(interval)
  }, [gracePeriodSeconds, slot])

  useEffect(() => {
    if (!sessionId) return
    let cancelled = false
    void fetch(`/api/checkin/sessions/${encodeURIComponent(sessionId)}`)
      .then((response) => (response.ok ? response.json() : null))
      .then((data: CheckinInfo | null) => {
        if (cancelled || !data) return
        setCheckinInfo(data)
        if (data.attendance) {
          // 只有準時／遲到才是真的簽到出席；請假、缺席等既有紀錄不得顯示
          // 「已完成點名」的安心文案，改以狀態專屬說明呈現。
          if (isCheckedInAttendanceStatus(data.attendance.status)) {
            setResult({
              kind: "success",
              duplicate: true,
              title: { zh: "已完成點名", en: "Check-in complete" },
              detail: buildCompletionDetail(data.attendance.status, data.attendance.attendedAt)
            })
          } else {
            setResult(buildRecordedStatusResult(data.attendance.status))
          }
        }
      })
      .catch(() => {
        // The QR token can still be submitted even if this display summary fails.
      })
    return () => {
      cancelled = true
    }
  }, [sessionId])

  async function submit() {
    if (!hasCheckinParams) {
      setResult({
        kind: "error",
        title: { zh: "QR Code 資料不完整", en: "Incomplete QR code data" },
        detail: {
          zh: "請重新掃描管理員顯示的 QR Code。",
          en: "Please scan the QR code shown by the administrator again."
        }
      })
      return
    }
    setIsSubmitting(true)
    setResult(null)
    try {
      const response = await fetch("/api/attendance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, sessionId })
      })
      const body = await response.json()
      if (response.status === 401) {
        setResult({
          kind: "info",
          title: { zh: "需要登入", en: "Sign-in required" },
          detail: {
            zh: "請先使用 Google 帳號登入，再提交點名。",
            en: "Please sign in with your Google account before checking in."
          },
          code: body.code
        })
        void login()
        return
      }
      if (response.ok && !isCheckedInAttendanceStatus(body.status)) {
        // 伺服器對既有紀錄（例如請假）也會回 duplicate 成功，但該狀態不是
        // 簽到出席，絕不能顯示簽到成功的安心文案，改呈現狀態專屬說明。
        setResult(buildRecordedStatusResult(body.status))
      } else {
        setResult(
          response.ok
            ? {
                kind: "success",
                duplicate: body.duplicate === true,
                title: {
                  zh: body.message ?? "點名成功",
                  en: localizeServerMessage(body.message, "en", {
                    zh: "點名成功",
                    en: "Checked in successfully"
                  })
                },
                detail: buildCompletionDetail(body.status, body.attendedAt)
              }
            : {
                kind: "error",
                title: { zh: "點名失敗", en: "Check-in failed" },
                detail: {
                  zh: localizeApiError(body, "zh-Hant", { zh: "請重新掃描 QR Code", en: "" }),
                  en: localizeApiError(body, "en", { zh: "", en: "Please scan the QR code again" })
                },
                code: body.code,
                suggestsRescan:
                  body.code === "TOKEN_INVALID" || /QR|失效|過期/.test(String(body.error ?? ""))
              }
        )
      }
      if (response.ok) {
        setCheckinInfo((current) => ({
          courseName: body.courseName ?? current?.courseName ?? "",
          sessionStatus: current?.sessionStatus ?? "active",
          officialStartTime: current?.officialStartTime ?? null,
          attendance: {
            status: body.status,
            attendedAt: body.attendedAt ?? null
          }
        }))
      }
    } catch {
      setResult({
        kind: "error",
        title: { zh: "網路異常", en: "Network error" },
        detail: { zh: "請重新掃描 QR Code", en: "Please scan the QR code again" },
        suggestsRescan: true
      })
    } finally {
      setIsSubmitting(false)
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: submit 為閉包函式，僅應在掃描參數變動時自動提交
  useEffect(() => {
    if (!hasCheckinParams || autoSubmitted || completedAttendance) return
    let cancelled = false
    void getSession().then((session) => {
      if (cancelled || !session) return
      setCurrentEmail(session.user?.email ?? null)
      setCurrentName(session.user?.role === "admin" ? null : (session.user?.name ?? null))
      setAutoSubmitted(true)
      void submit()
    })
    return () => {
      cancelled = true
    }
  }, [autoSubmitted, completedAttendance, hasCheckinParams, sessionId, token])

  async function login() {
    // Turnstile 已設定時：先把 widget token 送到伺服器端驗證並簽發
    // 單次驗證紀錄，通過後才 signIn。未驗證就直接 signIn 會被
    // Auth.js signIn callback 拒絕（A-B1），所以這裡先擋下並提示
    // 完成驗證，而不是放任使用者跳去 Google 又被導回來。
    if (turnstileEnabled) {
      if (turnstileVerified) {
        void signIn("google", { callbackUrl: window.location.href })
        return
      }
      if (!turnstileToken) {
        setResult({
          kind: "info",
          title: { zh: "請先完成機器人驗證", en: "Complete the human verification first" },
          detail: {
            zh: "請完成下方的 Cloudflare 驗證後，再使用 Google 登入。",
            en: "Please complete the Cloudflare verification below before signing in with Google."
          }
        })
        return
      }
      try {
        const response = await fetch("/api/auth/turnstile-verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: turnstileToken })
        })
        if (!response.ok) {
          resetTurnstileWidget()
          setResult({
            kind: "error",
            title: { zh: "機器人驗證未通過", en: "Human verification failed" },
            detail: {
              zh: "請重新完成 Cloudflare 驗證後再試一次。",
              en: "Please complete the Cloudflare verification again and retry."
            }
          })
          return
        }
        setTurnstileVerified(true)
      } catch {
        setResult({
          kind: "error",
          title: { zh: "網路異常", en: "Network error" },
          detail: {
            zh: "驗證請求失敗，請重新再試。",
            en: "The verification request failed. Please retry."
          }
        })
        return
      }
    }
    void signIn("google", { callbackUrl: window.location.href })
  }

  const totalForProgress = validitySeconds + gracePeriodSeconds
  const totalRemaining =
    remaining === null ? null : expired ? (acceptedRemaining ?? 0) : remaining + gracePeriodSeconds
  const progress =
    totalRemaining === null
      ? 0
      : Math.max(0, Math.min(100, (totalRemaining / totalForProgress) * 100))
  const inGracePeriod = expired && (acceptedRemaining ?? 0) > 0
  const shouldOfferRescan =
    result?.kind !== "success" &&
    result?.kind !== "notice" &&
    (!hasCheckinParams ||
      !slot ||
      (expired && (acceptedRemaining ?? 0) <= 0) ||
      (result?.kind === "error" && result.suggestsRescan === true))

  return (
    <main className="min-h-dvh grid place-items-start sm:place-items-center px-4 py-6 bg-linear-to-b from-primary-50 via-paper to-paper">
      <div className="w-full max-w-md">
        <div className="flex justify-end mb-3">
          <PreferenceControls />
        </div>
        <div className="flex items-center justify-center gap-2 mb-5">
          <span className="inline-grid place-items-center w-9 h-9 rounded-xl bg-linear-to-br from-primary-600 to-primary-300 text-white shadow-card">
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <path d="M9 11l3 3L22 4" />
              <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
            </svg>
          </span>
          <span className="font-semibold text-primary-900">{t("課程點名", "Roll Call")}</span>
        </div>

        <section
          ref={statusRegionRef}
          tabIndex={-1}
          className={`panel checkin-panel outline-none${result?.kind === "success" ? " is-success" : ""}`}
          style={{ marginTop: 0, padding: "22px 22px 24px" }}
        >
          {result?.kind === "success" && !result.duplicate && <CheckinCelebration />}
          <div className="sr-only" role="status" aria-live="polite">
            {result
              ? `${localized(result.title, locale)}。${localized(result.detail, locale)}`
              : ""}
          </div>
          <div className="mb-5 text-center">
            <p className="text-muted" style={{ margin: 0, fontSize: "0.8125rem" }}>
              {t("課程", "Course")}
            </p>
            <h1 style={{ margin: "2px 0 0", fontSize: "1.35rem" }}>{courseName}</h1>
            {checkinInfo?.officialStartTime && (
              <p className="text-muted" style={{ margin: "4px 0 0", fontSize: "0.875rem" }}>
                {t("點名時間：", "Roll call time: ")}
                {formatDateTimeForLocale(checkinInfo.officialStartTime, locale)}
              </p>
            )}
          </div>

          {/* Status header */}
          {!hasCheckinParams ? (
            <StatusHeader
              icon="warn"
              title={t("QR Code 資料不完整", "Incomplete QR code data")}
              subtitle={t(
                "請重新掃描管理員顯示的 QR Code",
                "Please scan the QR code shown by the administrator again"
              )}
            />
          ) : result?.kind === "notice" ? (
            // 已有紀錄但非簽到出席（請假／缺席等）：以區別於成功的圖示呈現
            // 實際狀態，缺席用警示圖示、其餘用資訊圖示，不用成功勾勾。
            <StatusHeader
              icon={result.recordStatus === "absent" ? "warn" : "info"}
              title={localized(result.title, locale)}
              subtitle={localized(result.detail, locale)}
            />
          ) : result?.kind === "success" ? (
            <StatusHeader
              icon="success"
              title={localized(result.title, locale)}
              subtitle={localized(result.detail, locale)}
            />
          ) : remaining === null ? (
            // 倒數尚未就緒（SSR／水合中）：先以中性畫面呈現，勿預設「已過期」。
            <StatusHeader
              icon="qr"
              title={t("點名資料載入中", "Loading check-in details")}
              subtitle={t(
                "請稍候；若畫面停在這裡，請重新掃描 QR Code",
                "Please wait. If this screen does not change, scan the QR code again"
              )}
            />
          ) : !slot ? (
            // Token 無法解析不是「過期」，是資料無法辨識——可能是掃描不完整。
            <StatusHeader
              icon="warn"
              title={t("QR Code 內容無法辨識", "QR code could not be read")}
              subtitle={t(
                "請重新掃描管理員顯示的最新 QR Code",
                "Please scan the latest QR code shown by the administrator"
              )}
            />
          ) : expired && (acceptedRemaining ?? 0) <= 0 ? (
            // 真的超出有效期限＋寬限：不預先下結論，點名以伺服器驗證結果為準。
            <StatusHeader
              icon="warn"
              title={t("已超出此組 QR Code 的顯示時限", "This QR code is past its display window")}
              subtitle={t(
                "請重新掃描最新的 QR Code 送出點名；若無法取得，請向授課老師回報",
                "Scan the latest QR code to check in. If you cannot, let your instructor know"
              )}
            />
          ) : inGracePeriod ? (
            <StatusHeader
              icon="info"
              title={t("QR Code 已更新", "QR code refreshed")}
              subtitle={t(
                `仍可在 ${acceptedRemaining} 秒內完成登入點名`,
                `You can still sign in and check in within ${acceptedRemaining} seconds`
              )}
            />
          ) : (
            <StatusHeader
              icon="qr"
              title={
                locale === "en" ? (
                  <span>
                    QR code refreshes in <span className="tabular">{remaining}</span> s
                  </span>
                ) : (
                  <span>
                    <span className="tabular">{remaining}</span> 秒後 QR Code 更新
                  </span>
                )
              }
              subtitle={t(
                "若已掃到，請按下方按鈕提交點名",
                "If you have scanned it, press the button below to check in"
              )}
            />
          )}
          {/* Progress bar */}
          {hasCheckinParams && result?.kind !== "success" && result?.kind !== "notice" && (
            <div
              className="mt-4 h-2 w-full rounded-full bg-primary-100 overflow-hidden"
              aria-hidden
            >
              <div
                className={`h-full rounded-full transition-[width] duration-1000 ease-linear ${
                  inGracePeriod ? "bg-accent" : "bg-primary-600"
                }`}
                style={{ width: `${progress}%` }}
              />
            </div>
          )}

          {result?.kind === "success" && (
            <div className="status-card success checkin-encouragement">
              <strong>
                {currentName
                  ? t(`${currentName}，簽到完成！`, `${currentName}, you're checked in!`)
                  : t("簽到完成！", "You're checked in!")}
              </strong>
              <p style={{ margin: 0 }}>
                {result.duplicate
                  ? t(
                      "這場點名你已經完成簽到，可以安心上課。",
                      "You've already checked in for this session. You're all set."
                    )
                  : t(
                      "做得好！你的出席已經記錄下來，專心上課，今天也一起加油。",
                      "Great job! Your attendance is recorded. Settle in and have a great class."
                    )}
              </p>
            </div>
          )}

          {/* Actions */}
          {currentEmail && (
            <div className="mt-4 rounded-md bg-primary-50 px-3 py-2 text-sm text-primary-900 grid gap-2">
              <p style={{ margin: 0 }}>
                {t("目前登入 Google 帳號：", "Signed in with Google account: ")}
                <strong>{currentEmail}</strong>
              </p>
              <SecureSignOutButton
                label={t("登出並更換 Google 帳號", "Sign out and switch Google account")}
                returnTo={`/checkin?sessionId=${encodeURIComponent(sessionId)}&token=${encodeURIComponent(token)}&validitySeconds=${validitySeconds}&gracePeriodSeconds=${gracePeriodSeconds}`}
                style={{ minHeight: 36, width: "100%" }}
              />
            </div>
          )}
          <div className="mt-5 grid gap-2">
            {shouldOfferRescan && (
              <button
                className="btn accent"
                onClick={() => setIsScannerOpen(true)}
                style={{ minHeight: 48, fontSize: "1rem", width: "100%" }}
                type="button"
              >
                {t("開啟相機重新掃描 QR Code", "Open camera to rescan the QR code")}
              </button>
            )}
            {result?.kind !== "success" && result?.kind !== "notice" && (
              <>
                {turnstileEnabled && turnstileSiteKey && (
                  <div>
                    <Script
                      src="https://challenges.cloudflare.com/turnstile/v0/api.js"
                      strategy="afterInteractive"
                    />
                    <div
                      ref={turnstileContainerRef}
                      style={{ display: "flex", justifyContent: "center", marginBottom: 8 }}
                    />
                    <p
                      className="text-muted"
                      style={{ margin: "0 0 8px", textAlign: "center", fontSize: "0.875rem" }}
                    >
                      {turnstileVerified
                        ? t("機器人驗證已通過，可以登入。", "Verification passed. You can sign in.")
                        : t(
                            "登入前請先完成機器人驗證。",
                            "Complete the verification below before signing in."
                          )}
                    </p>
                  </div>
                )}
                <button
                  className={shouldOfferRescan ? "btn secondary" : "btn accent"}
                  type="button"
                  disabled={!hasCheckinParams || isSubmitting}
                  onClick={submit}
                  style={{ minHeight: 48, fontSize: "1rem", width: "100%" }}
                >
                  {isSubmitting ? (
                    <>
                      <Spinner /> {t("提交中…", "Submitting…")}
                    </>
                  ) : (
                    t("提交點名", "Check in")
                  )}
                </button>
                <button
                  className="btn secondary"
                  type="button"
                  disabled={!hasCheckinParams}
                  onClick={login}
                  style={{ minHeight: 44, width: "100%" }}
                >
                  {t("使用 Google 登入", "Sign in with Google")}
                </button>
              </>
            )}
            {(result?.kind === "success" || result?.kind === "notice") && (
              <>
                {/* 歷史紀錄頁僅依登入身分顯示本人紀錄，連結不含任何識別資訊。 */}
                <Link
                  href="/history"
                  className="btn secondary"
                  style={{ minHeight: 44, width: "100%" }}
                >
                  {t("查看歷史點名紀錄", "View attendance history")}
                </Link>
                <p
                  className="text-muted"
                  style={{ margin: 0, textAlign: "center", fontSize: "0.875rem" }}
                >
                  {t("你可以關閉此分頁。", "You can close this tab.")}
                </p>
              </>
            )}
          </div>

          {/* Result card (non-success cases shown here as a sub-card; success already in header) */}
          {result && result.kind !== "success" && result.kind !== "notice" && (
            <div className={`status-card ${result.kind}`}>
              <strong>{localized(result.title, locale)}</strong>
              <p style={{ margin: 0 }}>{localized(result.detail, locale)}</p>
              {result.code && <ErrorCodeBadge code={result.code} />}
            </div>
          )}
          {isScannerOpen && <QRCodeRescanner onClose={() => setIsScannerOpen(false)} />}
        </section>

        <p
          className="text-muted"
          style={{ marginTop: 16, fontSize: "0.8125rem", textAlign: "center" }}
        >
          {t("系統將自動記錄你的點名時間", "Your check-in time is recorded automatically")}
        </p>
      </div>
    </main>
  )
}

function StatusHeader({
  icon,
  title,
  subtitle
}: {
  icon: "success" | "warn" | "info" | "qr"
  title: React.ReactNode
  subtitle: React.ReactNode
}) {
  const cfg = {
    success: {
      bg: "bg-success/10",
      color: "text-(--color-success-text)",
      iconColor: "var(--color-success)"
    },
    warn: {
      bg: "bg-warning/15",
      color: "text-(--color-warning-text)",
      iconColor: "var(--color-warning)"
    },
    info: { bg: "bg-info/10", color: "text-(--color-info-text)", iconColor: "var(--color-info)" },
    qr: { bg: "bg-primary-100", color: "text-primary-900", iconColor: "var(--color-primary)" }
  }[icon]

  return (
    <div className="flex items-start gap-3">
      <span
        className={`inline-grid place-items-center w-11 h-11 rounded-full ${cfg.bg} shrink-0${
          icon === "success" ? " checkin-success-badge" : ""
        }`}
        aria-hidden
      >
        {icon === "success" && (
          <svg
            width="22"
            height="22"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            style={{ color: cfg.iconColor }}
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <path className="check-draw" d="M20 6L9 17l-5-5" />
          </svg>
        )}
        {icon === "warn" && (
          <svg
            width="22"
            height="22"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            style={{ color: cfg.iconColor }}
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
            <path d="M12 9v4" />
            <path d="M12 17h.01" />
          </svg>
        )}
        {icon === "info" && (
          <svg
            width="22"
            height="22"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            style={{ color: cfg.iconColor }}
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <circle cx="12" cy="12" r="10" />
            <path d="M12 16v-4" />
            <path d="M12 8h.01" />
          </svg>
        )}
        {icon === "qr" && (
          <svg
            width="22"
            height="22"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            style={{ color: cfg.iconColor }}
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <rect x="3" y="3" width="7" height="7" />
            <rect x="14" y="3" width="7" height="7" />
            <rect x="3" y="14" width="7" height="7" />
            <path d="M14 14h3v3" />
            <path d="M21 21h-3v-3" />
            <path d="M14 21h.01" />
          </svg>
        )}
      </span>
      <div className="min-w-0">
        <h2 className={`m-0 ${cfg.color}`} style={{ fontSize: "1.125rem" }}>
          {title}
        </h2>
        <p className="text-muted" style={{ margin: "4px 0 0", fontSize: "0.9375rem" }}>
          {subtitle}
        </p>
      </div>
    </div>
  )
}

function Spinner() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" className="spin" aria-hidden>
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path
        d="M22 12a10 10 0 0 0-10-10"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </svg>
  )
}

/**
 * 已有出席紀錄但狀態不是簽到出席（請假／缺席等）時的專屬結果。
 * 不使用 success kind：不顯示慶祝、不說「簽到完成」，只如實告知目前
 * 登記的狀態與下一步（向授課老師確認），aria-live 也會照此播報。
 */
function buildRecordedStatusResult(status: string | null | undefined): {
  kind: "notice"
  title: LocalizedText
  detail: LocalizedText
  recordStatus?: string
} {
  const build = (locale: Locale) => {
    const en = locale === "en"
    const label = attendanceStatusLabel(status, locale)
    if (status === "leave") {
      return {
        title: en ? "Leave recorded for this class" : "這堂課已登記請假",
        detail: en
          ? "Your attendance for this class is recorded as Leave, not as checked in, so there is no need to check in again. If this looks wrong, please confirm with your instructor."
          : "系統目前將你這堂課的出席狀態記錄為「請假」，並非簽到出席，不需要再提交點名。若登記有誤，請向授課老師確認。"
      }
    }
    if (status === "absent") {
      return {
        title: en ? "Recorded as absent for this class" : "這堂課已登記缺席",
        detail: en
          ? "Your attendance for this class is recorded as Absent; you have not checked in. If you did attend, please let your instructor know right away."
          : "系統目前將你這堂課的出席狀態記錄為「缺席」，並未完成簽到。若你實際有到課，請立即向授課老師反應並確認紀錄。"
      }
    }
    return {
      title: en ? "Attendance record already exists" : "這堂課已有出席紀錄",
      detail: en
        ? `Your attendance for this class is recorded as ${label}, not as checked in. If this looks wrong, please confirm with your instructor.`
        : `系統目前將你這堂課的出席狀態記錄為「${label}」，並非簽到出席。若狀態有誤，請向授課老師確認。`
    }
  }
  const zh = build("zh-Hant")
  const en = build("en")
  return {
    kind: "notice",
    title: { zh: zh.title, en: en.title },
    detail: { zh: zh.detail, en: en.detail },
    recordStatus: status ?? undefined
  }
}

function buildCompletionDetail(
  status: string | null | undefined,
  attendedAt: string | null | undefined
): LocalizedText {
  const build = (locale: Locale) => {
    const en = locale === "en"
    const parts = [`${en ? "Status: " : "狀態："}${attendanceStatusLabel(status, locale)}`]
    const time = formatDateTimeForLocale(attendedAt, locale)
    if (time) parts.push(`${en ? "Checked in at: " : "簽到時間："}${time}`)
    return parts.join(" · ")
  }
  return { zh: build("zh-Hant"), en: build("en") }
}

function CheckinFallback() {
  const { t } = usePreferences()
  return (
    <main className="min-h-dvh grid place-items-center">
      <p className="text-muted">{t("載入中…", "Loading…")}</p>
    </main>
  )
}

export default function CheckinPage() {
  return (
    <Suspense fallback={<CheckinFallback />}>
      <CheckinContent />
    </Suspense>
  )
}
