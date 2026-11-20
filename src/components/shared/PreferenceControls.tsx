"use client"

import { usePreferences } from "@/components/shared/PreferencesProvider"
import type { ThemePreference } from "@/lib/i18n"

const THEME_OPTIONS: Array<{ value: ThemePreference; zh: string; en: string }> = [
  { value: "light", zh: "淺色", en: "Light" },
  { value: "dark", zh: "深色", en: "Dark" },
  { value: "system", zh: "跟隨系統", en: "System" }
]

export function PreferenceControls({
  variant = "default",
  className = ""
}: {
  variant?: "default" | "sidebar" | "floating"
  className?: string
}) {
  const { locale, theme, t, setLocale, setTheme } = usePreferences()
  const nextLocale = locale === "en" ? "zh-Hant" : "en"

  return (
    <div className={`preference-controls preference-controls-${variant} ${className}`.trim()}>
      <button
        type="button"
        className="preference-language"
        onClick={() => setLocale(nextLocale)}
        aria-label={t("切換為英文", "Switch to Traditional Chinese")}
        title={t("切換為英文", "Switch to Traditional Chinese")}
      >
        <GlobeIcon />
        <span lang={nextLocale}>{locale === "en" ? "中文" : "EN"}</span>
      </button>
      <div className="preference-theme" role="radiogroup" aria-label={t("主題", "Theme")}>
        {THEME_OPTIONS.map((option) => {
          const label = t(option.zh, option.en)
          const selected = theme === option.value
          return (
            // biome-ignore lint/a11y/useSemanticElements: 以按鈕呈現的單選圖示群組，保留鍵盤與螢幕閱讀器語意。
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={label}
              title={label}
              className={selected ? "active" : undefined}
              onClick={() => setTheme(option.value)}
            >
              <ThemeIcon value={option.value} />
            </button>
          )
        })}
      </div>
    </div>
  )
}

const ICON_PROPS = {
  width: 16,
  height: 16,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const
}

function GlobeIcon() {
  return (
    <svg {...ICON_PROPS} aria-hidden>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
    </svg>
  )
}

function ThemeIcon({ value }: { value: ThemePreference }) {
  if (value === "light") {
    return (
      <svg {...ICON_PROPS} aria-hidden>
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
      </svg>
    )
  }
  if (value === "dark") {
    return (
      <svg {...ICON_PROPS} aria-hidden>
        <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
      </svg>
    )
  }
  return (
    <svg {...ICON_PROPS} aria-hidden>
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8M12 16v4" />
    </svg>
  )
}
