import { describe, expect, it } from "vitest"
import {
  createTranslator,
  formatDateTimeForLocale,
  localeFromAcceptLanguage,
  normalizeLocale,
  normalizeTheme,
  resolveLocale,
  weekdayLabel
} from "@/lib/i18n"

describe("locale resolution", () => {
  it("prefers a valid saved cookie over the browser language", () => {
    expect(resolveLocale("en", "zh-TW,zh;q=0.9")).toBe("en")
    expect(resolveLocale("zh-Hant", "en-US,en;q=0.9")).toBe("zh-Hant")
  })

  it("ignores invalid cookie values and falls back to Accept-Language", () => {
    expect(resolveLocale("fr", "en-GB,en;q=0.8")).toBe("en")
    expect(resolveLocale(undefined, "zh-TW")).toBe("zh-Hant")
    expect(normalizeLocale("EN")).toBeNull()
  })

  it("uses English only when the highest-priority browser language is English", () => {
    expect(localeFromAcceptLanguage("en-US,en;q=0.9,zh-TW;q=0.8")).toBe("en")
    expect(localeFromAcceptLanguage("en")).toBe("en")
    expect(localeFromAcceptLanguage("zh-TW,en;q=0.9")).toBe("zh-Hant")
    expect(localeFromAcceptLanguage("ja,en;q=0.8")).toBe("zh-Hant")
  })

  it("orders languages by q weight rather than position", () => {
    expect(localeFromAcceptLanguage("zh-TW;q=0.5,en-US;q=0.9")).toBe("en")
    expect(localeFromAcceptLanguage("en;q=0.2,zh-TW;q=0.7")).toBe("zh-Hant")
    expect(localeFromAcceptLanguage("en;q=0,zh-TW;q=0.1")).toBe("zh-Hant")
  })

  it("falls back to Traditional Chinese for missing or malformed headers", () => {
    expect(localeFromAcceptLanguage(null)).toBe("zh-Hant")
    expect(localeFromAcceptLanguage("")).toBe("zh-Hant")
    expect(localeFromAcceptLanguage("*")).toBe("zh-Hant")
    expect(localeFromAcceptLanguage("en;q=abc")).toBe("zh-Hant")
    expect(localeFromAcceptLanguage("@@@,;;;")).toBe("zh-Hant")
  })
})

describe("theme preference", () => {
  it("accepts the three supported values and defaults to system", () => {
    expect(normalizeTheme("light")).toBe("light")
    expect(normalizeTheme("dark")).toBe("dark")
    expect(normalizeTheme("system")).toBe("system")
    expect(normalizeTheme("sepia")).toBe("system")
    expect(normalizeTheme(undefined)).toBe("system")
  })
})

describe("translation helpers", () => {
  it("returns the string for the active locale", () => {
    expect(createTranslator("zh-Hant")("課程", "Course")).toBe("課程")
    expect(createTranslator("en")("課程", "Course")).toBe("Course")
  })

  it("labels weekdays in both languages", () => {
    expect(weekdayLabel(0, "zh-Hant")).toBe("星期日")
    expect(weekdayLabel(1, "en")).toBe("Monday")
  })

  it("formats dates in Taipei time with a 24-hour clock for each locale", () => {
    // ICU 可能以細空白（U+2009）分隔日期與時間，比對前先統一空白。
    const format = (...args: Parameters<typeof formatDateTimeForLocale>) =>
      formatDateTimeForLocale(...args)?.replace(/\s+/gu, " ")
    const value = "2026-11-20T07:04:05Z"
    expect(format(value, "zh-Hant")).toBe("2026/11/20 15:04:05")
    expect(format(value, "en")).toBe("11/20/2026, 15:04:05")
    expect(format("2026-11-19T16:30:00Z", "en")).toBe("11/20/2026, 00:30:00")
    expect(formatDateTimeForLocale(null, "en")).toBeNull()
    expect(formatDateTimeForLocale("not a date", "zh-Hant")).toBeNull()
  })
})
