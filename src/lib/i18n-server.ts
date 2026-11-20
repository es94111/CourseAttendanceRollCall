import { cookies, headers } from "next/headers"
import { cache } from "react"
import {
  createTranslator,
  LOCALE_COOKIE,
  normalizeTheme,
  resolveLocale,
  THEME_COOKIE
} from "@/lib/i18n"

/** 伺服器端元件讀取目前請求的語言與主題偏好（同一請求內只解析一次）。 */
export const getPreferences = cache(async () => {
  const [cookieStore, headerStore] = await Promise.all([cookies(), headers()])
  const locale = resolveLocale(
    cookieStore.get(LOCALE_COOKIE)?.value,
    headerStore.get("accept-language")
  )
  const theme = normalizeTheme(cookieStore.get(THEME_COOKIE)?.value)
  return { locale, theme, t: createTranslator(locale) }
})
