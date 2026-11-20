"use client"

import { useRouter } from "next/navigation"
import { createContext, useCallback, useContext, useMemo, useState } from "react"
import { localizeApiError } from "@/lib/api-error-messages"
import {
  createTranslator,
  DEFAULT_LOCALE,
  DEFAULT_THEME,
  LOCALE_COOKIE,
  type Locale,
  PREFERENCE_COOKIE_MAX_AGE_SECONDS,
  THEME_COOKIE,
  type ThemePreference,
  type Translate
} from "@/lib/i18n"

interface PreferencesValue {
  locale: Locale
  theme: ThemePreference
  t: Translate
  setLocale: (locale: Locale) => void
  setTheme: (theme: ThemePreference) => void
  apiErrorMessage: (body: unknown, zhFallback: string, enFallback: string) => string
}

const PreferencesContext = createContext<PreferencesValue | null>(null)

function writePreferenceCookie(name: string, value: string) {
  const secure = window.location.protocol === "https:" ? "; Secure" : ""
  // biome-ignore lint/suspicious/noDocumentCookie: 偏好需在伺服器端渲染時讀取，且 Cookie Store API 尚未普及。
  document.cookie = `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${PREFERENCE_COOKIE_MAX_AGE_SECONDS}; SameSite=Lax${secure}`
}

export function PreferencesProvider({
  initialLocale,
  initialTheme,
  children
}: {
  initialLocale: Locale
  initialTheme: ThemePreference
  children: React.ReactNode
}) {
  const router = useRouter()
  const [locale, setLocaleState] = useState(initialLocale)
  const [theme, setThemeState] = useState(initialTheme)

  const setLocale = useCallback(
    (next: Locale) => {
      writePreferenceCookie(LOCALE_COOKIE, next)
      document.documentElement.lang = next
      setLocaleState(next)
      router.refresh()
    },
    [router]
  )

  const setTheme = useCallback((next: ThemePreference) => {
    writePreferenceCookie(THEME_COOKIE, next)
    document.documentElement.dataset.theme = next
    setThemeState(next)
  }, [])

  const t = useMemo(() => createTranslator(locale), [locale])
  const apiErrorMessage = useCallback(
    (body: unknown, zhFallback: string, enFallback: string) =>
      localizeApiError(body, locale, { zh: zhFallback, en: enFallback }),
    [locale]
  )

  const value = useMemo<PreferencesValue>(
    () => ({ locale, theme, t, setLocale, setTheme, apiErrorMessage }),
    [locale, theme, t, setLocale, setTheme, apiErrorMessage]
  )

  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>
}

const FALLBACK_PREFERENCES: PreferencesValue = {
  locale: DEFAULT_LOCALE,
  theme: DEFAULT_THEME,
  t: createTranslator(DEFAULT_LOCALE),
  setLocale: () => undefined,
  setTheme: () => undefined,
  apiErrorMessage: (body, zhFallback, enFallback) =>
    localizeApiError(body, DEFAULT_LOCALE, { zh: zhFallback, en: enFallback })
}

export function usePreferences() {
  return useContext(PreferencesContext) ?? FALLBACK_PREFERENCES
}
