// 介面語言與主題偏好的共用設定：伺服器端與瀏覽器端都會引用，因此不可匯入
// next/headers 等僅限伺服器的模組。偏好存在瀏覽器 Cookie，登入前後、登出後都有效。

export const LOCALES = ["zh-Hant", "en"] as const
export type Locale = (typeof LOCALES)[number]
export const DEFAULT_LOCALE: Locale = "zh-Hant"

export const THEME_PREFERENCES = ["system", "light", "dark"] as const
export type ThemePreference = (typeof THEME_PREFERENCES)[number]
export const DEFAULT_THEME: ThemePreference = "system"

export const LOCALE_COOKIE = "ui-locale"
export const THEME_COOKIE = "ui-theme"
export const PREFERENCE_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365

export const APP_TIME_ZONE = "Asia/Taipei"

export interface LocalizedText {
  zh: string
  en: string
}

export type Translate = (zh: string, en: string) => string

export function normalizeLocale(value: string | null | undefined): Locale | null {
  return value === "zh-Hant" || value === "en" ? value : null
}

const LANGUAGE_TAG = /^[a-z]{1,8}(-[a-z0-9]{1,8})*$/

/**
 * 依 Accept-Language 的 q 權重找出瀏覽器最優先的語言：最優先為 en* 時顯示英文，
 * 其他語言（含格式錯誤或未提供）一律顯示繁體中文。權重相同時以先出現者為準。
 */
export function localeFromAcceptLanguage(header: string | null | undefined): Locale {
  if (!header) return DEFAULT_LOCALE
  let bestTag: string | null = null
  let bestWeight = 0
  for (const part of header.split(",")) {
    const [rawTag = "", ...params] = part.split(";")
    const tag = rawTag.trim().toLowerCase()
    if (!LANGUAGE_TAG.test(tag)) continue
    let weight = 1
    for (const param of params) {
      const [key = "", value = ""] = param.split("=")
      if (key.trim().toLowerCase() !== "q") continue
      const parsed = Number(value.trim())
      weight = Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : 0
    }
    if (weight > bestWeight) {
      bestTag = tag
      bestWeight = weight
    }
  }
  return bestTag === "en" || bestTag?.startsWith("en-") ? "en" : DEFAULT_LOCALE
}

/** 已儲存的 Cookie 偏好優先；沒有有效 Cookie 時才依瀏覽器語言判斷。 */
export function resolveLocale(
  cookieValue: string | null | undefined,
  acceptLanguage: string | null | undefined
): Locale {
  return normalizeLocale(cookieValue) ?? localeFromAcceptLanguage(acceptLanguage)
}

export function normalizeTheme(value: string | null | undefined): ThemePreference {
  return value === "light" || value === "dark" || value === "system" ? value : DEFAULT_THEME
}

export function createTranslator(locale: Locale): Translate {
  return locale === "en" ? (_zh, en) => en : (zh) => zh
}

export function localized(text: LocalizedText, locale: Locale) {
  return locale === "en" ? text.en : text.zh
}

export function intlLocale(locale: Locale) {
  return locale === "en" ? "en-US" : "zh-TW"
}

const DEFAULT_DATE_TIME_FIELDS: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit"
}

const DATE_TIME_FIELD_KEYS = [
  "year",
  "month",
  "day",
  "weekday",
  "hour",
  "minute",
  "second",
  "dateStyle",
  "timeStyle"
] as const

/**
 * 介面上的日期時間一律以台北時區、24 小時制顯示；中文使用 zh-TW 格式，英文使用 en-US 格式。
 * 未指定欄位時顯示完整的年月日與時分秒。
 */
export function formatDateTimeForLocale(
  value: Date | string | number | null | undefined,
  locale: Locale,
  options: Intl.DateTimeFormatOptions = {}
): string | null {
  if (value === null || value === undefined || value === "") return null
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return null
  const hasFields = DATE_TIME_FIELD_KEYS.some((key) => options[key] !== undefined)
  return new Intl.DateTimeFormat(intlLocale(locale), {
    timeZone: APP_TIME_ZONE,
    hourCycle: "h23",
    ...(hasFields ? {} : DEFAULT_DATE_TIME_FIELDS),
    ...options
  }).format(date)
}

const WEEKDAY_LABELS: LocalizedText[] = [
  { zh: "星期日", en: "Sunday" },
  { zh: "星期一", en: "Monday" },
  { zh: "星期二", en: "Tuesday" },
  { zh: "星期三", en: "Wednesday" },
  { zh: "星期四", en: "Thursday" },
  { zh: "星期五", en: "Friday" },
  { zh: "星期六", en: "Saturday" }
]

/** dayOfWeek 以 0 代表星期日，與 Course.dayOfWeek 一致。 */
export function weekdayLabel(dayOfWeek: number, locale: Locale) {
  const label = WEEKDAY_LABELS[dayOfWeek]
  return label ? localized(label, locale) : String(dayOfWeek)
}
