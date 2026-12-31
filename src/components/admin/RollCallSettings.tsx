"use client"
import { useState } from "react"
import { usePreferences } from "@/components/shared/PreferencesProvider"
import { type Presets, validMinutes, validPresets } from "@/lib/quick-rollcall"

export function RollCallSettings({
  config,
  canEdit,
  endTime,
  busy,
  save
}: {
  config: Presets
  canEdit: boolean
  endTime?: string
  busy: boolean
  save: (next: Presets) => void
}) {
  const { t } = usePreferences()
  const [draft, setDraft] = useState(config)
  const [custom, setCustom] = useState("")
  const [error, setError] = useState("")
  function add() {
    const n = Number(custom)
    if (!validMinutes(n) || draft.slots.includes(n)) {
      setError(
        t(
          "請填入未重複的整數，範圍是 1 到 1440 分鐘。",
          "Enter a unique whole number from 1 to 1440."
        )
      )
      return
    }
    setDraft({ ...draft, slots: [...draft.slots, n].sort((a, b) => a - b) })
    setCustom("")
    setError("")
  }
  function remove(n: number) {
    const slots = draft.slots.filter((s) => s !== n)
    if (slots.length)
      setDraft({ ...draft, slots, minutes: n === draft.minutes ? slots[0] : draft.minutes })
  }
  return (
    <form
      className="roll-form"
      onSubmit={(e) => {
        e.preventDefault()
        const form = new FormData(e.currentTarget)
        const next = canEdit
          ? {
              ...draft,
              startTime: String(form.get("startTime")),
              lateThresholdMinutes: Number(form.get("late"))
            }
          : draft
        if (custom) {
          setError(t("請先新增或清空輸入的分鐘數。", "Add or clear the minutes first."))
          return
        }
        if (!validPresets(next) || (endTime && next.startTime >= endTime)) {
          setError(
            t(
              "請檢查分鐘數，上課時間需早於下課。",
              "Check minutes and set the start before the end of class."
            )
          )
          return
        }
        setError("")
        save(next)
      }}
    >
      <fieldset disabled={busy}>
        <legend>{t("開放時長快捷選項", "Check-in window presets")}</legend>
        <div className="roll-actions">
          {draft.slots.map((n) => (
            <button
              type="button"
              key={n}
              disabled={draft.slots.length === 1}
              className="btn secondary"
              aria-label={t(`移除 ${n} 分鐘`, `Remove ${n} minutes`)}
              onClick={() => remove(n)}
            >
              {n} {t("分", "min")} ×
            </button>
          ))}
        </div>
        <div className="roll-actions">
          <input
            aria-label={t("新增分鐘數", "New duration")}
            placeholder={t("輸入分鐘數", "Minutes")}
            type="number"
            min={1}
            max={1440}
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault()
                add()
              }
            }}
          />
          <button type="button" className="btn secondary" onClick={add}>
            {t("新增", "Add")}
          </button>
        </div>
        <label>
          {t("預設開放時間（本機）", "Default window (this browser)")}
          <select
            value={draft.minutes}
            onChange={(e) => setDraft({ ...draft, minutes: Number(e.target.value) })}
          >
            {draft.slots.map((n) => (
              <option key={n} value={n}>
                {n} {t("分鐘", "minutes")}
              </option>
            ))}
          </select>
        </label>
        {canEdit && (
          <>
            <label>
              {t("正式上課時間", "Scheduled start")}
              <input type="time" required name="startTime" defaultValue={draft.startTime} />
            </label>
            <label>
              {t("遲到門檻（分鐘）", "Late threshold (min)")}
              <input
                name="late"
                type="number"
                min="0"
                max={endTime ? 1440 : 180}
                required
                defaultValue={draft.lateThresholdMinutes}
              />
            </label>
            <p className="text-muted">
              {t(
                "上課時間加上門檻，超過才算遲到。儲存後會沿用在這門課。",
                "Only check-ins after the cutoff are late. These settings apply to this course."
              )}
            </p>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <button className="btn" type="submit">
          {t("儲存為預設", "Save defaults")}
        </button>
      </fieldset>
    </form>
  )
}
