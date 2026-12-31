"use client"

import { useRouter } from "next/navigation"
import { useEffect, useMemo, useState, useTransition } from "react"
import { usePreferences } from "@/components/shared/PreferencesProvider"

function todayDateTime(time: string) {
  const now = new Date()
  const [hour = "09", minute = "00"] = time.split(":")
  now.setHours(Number(hour), Number(minute), 0, 0)
  const offset = now.getTimezoneOffset()
  const local = new Date(now.getTime() - offset * 60_000)
  return local.toISOString().slice(0, 16)
}

const DEFAULT_ADVANCED_SETTINGS = {
  autoExpireMinutes: 90,
  qrCodeValiditySeconds: 15,
  gracePeriodSeconds: 5
}

type AdvancedSettings = typeof DEFAULT_ADVANCED_SETTINGS

function advancedSettingsStorageKey(courseId: string) {
  return `rollcall:advancedSettings:${courseId}`
}

// 寬限預設值遷移旗標（v0.14.1 第二輪修復）：只遷移一次的依據。
function graceDefaultMigrationKey(courseId: string) {
  return `rollcall:graceDefaultMigrated:${courseId}`
}

export function loadSavedAdvancedSettings(courseId: string): AdvancedSettings | null {
  try {
    const raw = window.localStorage.getItem(advancedSettingsStorageKey(courseId))
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<Record<keyof AdvancedSettings, unknown>>
    const autoExpireMinutes = Number(parsed.autoExpireMinutes)
    const qrCodeValiditySeconds = Number(parsed.qrCodeValiditySeconds)
    const gracePeriodSeconds = Number(parsed.gracePeriodSeconds)
    if (
      !Number.isFinite(autoExpireMinutes) ||
      !Number.isFinite(qrCodeValiditySeconds) ||
      !Number.isFinite(gracePeriodSeconds)
    ) {
      return null
    }
    // v0.14.1：寬限預設值由 60 秒改為 5 秒。舊版以預設值送出過的課程，
    // localStorage 會存著 60——那幾乎都是「沒改過、直接用預設值」的
    // 舊預設，不是管理員刻意選的 60。只遷移一次：旗標未設時把存著的
    // 60 換成 5，並把遷移後的設定寫回、設旗標；旗標已設時，存著的 60
    // 就是管理員刻意選的，此後留存，不再動它。
    let savedGrace = gracePeriodSeconds
    if (gracePeriodSeconds === 60) {
      const migrated = window.localStorage.getItem(graceDefaultMigrationKey(courseId)) === "1"
      if (!migrated) {
        savedGrace = 5
        try {
          window.localStorage.setItem(
            advancedSettingsStorageKey(courseId),
            JSON.stringify({
              autoExpireMinutes,
              qrCodeValiditySeconds,
              gracePeriodSeconds: 5
            })
          )
          window.localStorage.setItem(graceDefaultMigrationKey(courseId), "1")
        } catch {
          // 寫回失敗時不視為已遷移，下次載入再試一次。
        }
      }
    }
    return { autoExpireMinutes, qrCodeValiditySeconds, gracePeriodSeconds: savedGrace }
  } catch {
    return null
  }
}

function saveAdvancedSettings(courseId: string, settings: AdvancedSettings) {
  try {
    window.localStorage.setItem(advancedSettingsStorageKey(courseId), JSON.stringify(settings))
  } catch {
    // localStorage 不可用（例如無痕模式）時安靜略過，不影響點名建立
  }
}

export function OpenSessionForm({
  courseId,
  defaultStartTime,
  activeSessionId
}: {
  courseId: string
  defaultStartTime: string
  activeSessionId?: string
}) {
  const router = useRouter()
  const { t, apiErrorMessage } = usePreferences()
  const [error, setError] = useState("")
  const [isSaving, setIsSaving] = useState(false)
  const [isPending, startTransition] = useTransition()
  const [advancedSettings, setAdvancedSettings] =
    useState<AdvancedSettings>(DEFAULT_ADVANCED_SETTINGS)
  const [restoredFromSaved, setRestoredFromSaved] = useState(false)
  const defaultOfficialStartTime = useMemo(
    () => todayDateTime(defaultStartTime),
    [defaultStartTime]
  )

  useEffect(() => {
    const saved = loadSavedAdvancedSettings(courseId)
    if (saved) {
      setAdvancedSettings(saved)
      setRestoredFromSaved(true)
    }
  }, [courseId])

  function updateAdvancedSetting(key: keyof AdvancedSettings, rawValue: string) {
    setAdvancedSettings((prev) => ({ ...prev, [key]: Number(rawValue) }))
  }

  function resetAdvancedSettings() {
    setAdvancedSettings(DEFAULT_ADVANCED_SETTINGS)
    setRestoredFromSaved(false)
  }

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError("")
    const formData = new FormData(event.currentTarget)
    const officialStart = String(formData.get("officialStartTime") ?? "")
    const officialStartDate = new Date(officialStart)
    if (!officialStart || Number.isNaN(officialStartDate.getTime())) {
      setError(t("請輸入有效的官方開始時間", "Please enter a valid official start time"))
      return
    }
    const autoExpireMinutes = Number(formData.get("autoExpireMinutes") || 90)
    const qrCodeValiditySeconds = Number(formData.get("qrCodeValiditySeconds") || 15)
    const gracePeriodSeconds = Number(formData.get("gracePeriodSeconds") || 5)
    if (!Number.isFinite(autoExpireMinutes) || autoExpireMinutes <= 0) {
      setError(t("自動逾時分鐘必須大於 0", "Auto-close minutes must be greater than 0"))
      return
    }
    if (!Number.isFinite(qrCodeValiditySeconds) || qrCodeValiditySeconds < 5) {
      setError(t("QR Code 有效秒數必須至少 5 秒", "QR code validity must be at least 5 seconds"))
      return
    }
    if (!Number.isFinite(gracePeriodSeconds) || gracePeriodSeconds <= 0) {
      setError(t("QR 寬限秒數必須大於 0", "QR grace seconds must be greater than 0"))
      return
    }
    // 與伺服器端 zod max(120) 一致：手動輸入超過上限時在前端先擋下，
    // 不必等伺服器回 400。
    if (gracePeriodSeconds > 120) {
      setError(t("QR 寬限秒數不可超過 120 秒", "QR grace seconds must not exceed 120 seconds"))
      return
    }
    const payload = {
      officialStartTime: officialStartDate.toISOString(),
      autoExpireMinutes,
      qrCodeValiditySeconds,
      gracePeriodSeconds
    }
    setIsSaving(true)
    const response = await fetch(`/api/courses/${courseId}/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    })
    const body = await response.json().catch(() => ({}))
    setIsSaving(false)
    if (!response.ok) {
      setError(apiErrorMessage(body, "開啟點名失敗", "Failed to start the roll call"))
      return
    }
    saveAdvancedSettings(courseId, { autoExpireMinutes, qrCodeValiditySeconds, gracePeriodSeconds })
    startTransition(() => router.push(`/sessions/${body.id}`))
  }

  return (
    <section className="panel session-launcher">
      <div className="panel-header">
        <div>
          <h2>
            {activeSessionId
              ? t("點名正在進行", "Roll call in progress")
              : t("設定點名時間", "Set the roll-call time")}
          </h2>
          <p>
            {activeSessionId
              ? t(
                  "學生目前仍可掃描 QR Code，請回到點名頁查看即時人數。",
                  "Students can still scan the QR code. Go back to the roll-call page to see live counts."
                )
              : t(
                  "遲到時間會以「官方開始時間」為基準，不受建立 QR Code 的時間影響。",
                  "Lateness is measured from the official start time, not from when the QR code is created."
                )}
          </p>
        </div>
        {activeSessionId && (
          <span className="badge active">
            <span className="dot" aria-hidden />
            {t("進行中", "Active")}
          </span>
        )}
      </div>

      {activeSessionId ? (
        <div className="live-session-callout">
          <span className="live-session-icon" aria-hidden>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <rect x="3" y="3" width="7" height="7" />
              <rect x="14" y="3" width="7" height="7" />
              <rect x="3" y="14" width="7" height="7" />
              <path d="M14 14h3v3M21 21h-3v-3M14 21h.01" />
            </svg>
          </span>
          <div>
            <strong>
              {t("此課程已有進行中的點名", "This course already has an active roll call")}
            </strong>
            <p>
              {t(
                "同一門課同時間只能有一個點名 Session。",
                "A course can have only one roll-call session at a time."
              )}
            </p>
          </div>
          <button
            className="btn accent"
            type="button"
            onClick={() => router.push(`/sessions/${activeSessionId}`)}
          >
            {t("回到即時點名", "Back to live roll call")}
          </button>
        </div>
      ) : (
        <form onSubmit={onSubmit}>
          <div className="field session-time-field">
            <label htmlFor="official-start-time">{t("官方開始時間", "Official start time")}</label>
            <input
              id="official-start-time"
              name="officialStartTime"
              type="datetime-local"
              defaultValue={defaultOfficialStartTime}
              required
            />
            <span className="hint">
              {t(
                "請確認日期與時間正確；建立後仍可關閉或作廢本次點名。",
                "Check the date and time. You can still close or void this roll call after creating it."
              )}
            </span>
          </div>

          <details className="advanced-settings">
            <summary>
              {t("進階設定", "Advanced settings")}
              <span>
                {restoredFromSaved
                  ? t("已套用上次使用的設定", "Using your last settings")
                  : t("一般情況可使用預設值", "Defaults work for most cases")}
              </span>
            </summary>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="auto-expire-minutes">{t("自動關閉", "Auto-close after")}</label>
                <div className="input-suffix">
                  <input
                    id="auto-expire-minutes"
                    name="autoExpireMinutes"
                    type="number"
                    min={1}
                    value={advancedSettings.autoExpireMinutes}
                    onChange={(event) =>
                      updateAdvancedSetting("autoExpireMinutes", event.target.value)
                    }
                    required
                  />
                  <span>{t("分鐘", "min")}</span>
                </div>
              </div>
              <div className="field">
                <label htmlFor="qr-validity-seconds">{t("QR Code 輪換", "QR code rotation")}</label>
                <div className="input-suffix">
                  <input
                    id="qr-validity-seconds"
                    name="qrCodeValiditySeconds"
                    type="number"
                    min={5}
                    value={advancedSettings.qrCodeValiditySeconds}
                    onChange={(event) =>
                      updateAdvancedSetting("qrCodeValiditySeconds", event.target.value)
                    }
                    required
                  />
                  <span>{t("秒", "s")}</span>
                </div>
              </div>
              <div className="field">
                <label htmlFor="grace-period-seconds">{t("登入寬限", "Sign-in grace")}</label>
                <div className="input-suffix">
                  <input
                    id="grace-period-seconds"
                    name="gracePeriodSeconds"
                    type="number"
                    min={1}
                    max={120}
                    value={advancedSettings.gracePeriodSeconds}
                    onChange={(event) =>
                      updateAdvancedSetting("gracePeriodSeconds", event.target.value)
                    }
                    required
                  />
                  <span>{t("秒", "s")}</span>
                </div>
              </div>
            </div>
            <div className="advanced-settings-footer">
              <span>
                {t(
                  "送出後會自動記住這些數值，供下次點名使用。",
                  "These values are remembered for your next roll call after you submit."
                )}
              </span>
              <button type="button" className="reset-defaults-btn" onClick={resetAdvancedSettings}>
                {t("恢復預設值", "Restore defaults")}
              </button>
            </div>
          </details>

          <button
            className="btn accent launch-button"
            type="submit"
            disabled={isPending || isSaving}
          >
            {isPending || isSaving
              ? t("正在建立 QR Code…", "Creating QR code…")
              : t("建立並顯示 QR Code", "Create and show QR code")}
          </button>
        </form>
      )}

      {error && (
        <div className="status-card error" role="alert">
          <strong>{t("無法開啟點名", "Could not start the roll call")}</strong>
          <p style={{ margin: 0 }}>{error}</p>
        </div>
      )}
    </section>
  )
}
