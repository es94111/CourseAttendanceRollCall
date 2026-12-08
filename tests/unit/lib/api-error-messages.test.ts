import { readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  API_MESSAGES_EN,
  localizeApiError,
  localizeServerMessage,
  translateApiMessage
} from "@/lib/api-error-messages"
import {
  STUDENT_DELETE_OUT_OF_SCOPE_MESSAGE,
  STUDENT_EDIT_OUT_OF_SCOPE_MESSAGE
} from "@/lib/student-scope"

const ROOT = path.resolve(__dirname, "../../..")
const HAN = /\p{Script=Han}/u

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) return sourceFiles(full)
    return /\.tsx?$/.test(entry) ? [full] : []
  })
}

function read(relativePath: string) {
  return readFileSync(path.join(ROOT, relativePath), "utf8")
}

function collect(source: string, pattern: RegExp) {
  return [...source.matchAll(pattern)].map((match) => match[1]).filter((value) => HAN.test(value))
}

// 回傳給前端或顯示在畫面上的伺服器訊息來源
const apiSources = [
  ...sourceFiles(path.join(ROOT, "src/app/api")),
  path.join(ROOT, "src/lib/api.ts")
].map((file) => readFileSync(file, "utf8"))

const literalMessages = [
  ...apiSources.flatMap((source) => collect(source, /(?<![.\w])error\(\s*"([^"]+)"/g)),
  ...apiSources.flatMap((source) => collect(source, /\b(?:error|message|reason):\s*"([^"]+)"/g)),
  ...collect(read("src/lib/request-security.ts"), /RequestSecurityError\(\s*"([^"]+)"/g),
  ...collect(read("src/lib/validation.ts"), /"([^"]+)"/g),
  ...collect(read("src/lib/connection-access.ts"), /new Error\(\s*"([^"]+)"/g),
  ...collect(read("src/lib/connection-access.ts"), /reason:\s*"([^"]+)"/g),
  ...collect(read("src/lib/ragic.ts"), /new Ragic(?:Config|Api)Error\(\s*"([^"]+)"/g),
  ...collect(read("src/lib/ragic.ts"), /message:\s*"([^"]+)"/g),
  ...collect(read("src/lib/ragic-sync.ts"), /new Error\(\s*"([^"]+)"/g)
]

const templateMessages = [
  ...apiSources.flatMap((source) => collect(source, /(?<![.\w])error\(\s*`([^`]+)`/g)),
  ...collect(read("src/lib/request-security.ts"), /RequestSecurityError\(\s*`([^`]+)`/g),
  ...collect(read("src/lib/ragic.ts"), /new Ragic(?:Config|Api)Error\(\s*`([^`]+)`/g),
  ...collect(read("src/lib/connection-access.ts"), /`(此連線來源符合封鎖規則：[^`]+)`/g)
]

describe("API message catalog coverage", () => {
  it("finds the server messages it is meant to guard", () => {
    expect(literalMessages.length).toBeGreaterThan(80)
    expect(templateMessages.length).toBeGreaterThan(4)
  })

  it("has an English translation for the out-of-scope student messages", () => {
    // 這兩則訊息以常數經 ApiRouteError 丟出，不在下方字面值掃描的範圍內，另外把關：
    // 少了翻譯時英文介面只會看到籠統的「權限不足」，使用者不知道要找管理員。
    for (const message of [
      STUDENT_EDIT_OUT_OF_SCOPE_MESSAGE,
      STUDENT_DELETE_OUT_OF_SCOPE_MESSAGE
    ]) {
      expect(API_MESSAGES_EN[message]).toBeTruthy()
      expect(translateApiMessage(message)).toBe(API_MESSAGES_EN[message])
    }
  })

  it("has an English translation for every literal server message", () => {
    const missing = [...new Set(literalMessages)].filter((message) => !API_MESSAGES_EN[message])
    expect(missing).toEqual([])
  })

  it("translates every dynamic server message pattern", () => {
    // 以接近實際的值代入插值：帶中文預設值的運算式取其預設值，規則描述取實際格式。
    const sample = (expression: string) => {
      if (expression.startsWith("describeRuleTarget")) return "IP 203.0.113.10"
      const fallback = expression.match(/"([^"]*)"/)?.[1]
      return fallback && HAN.test(fallback) ? fallback : "123"
    }
    const missing = templateMessages
      .map((template) => template.replace(/\$\{([^}]+)\}/g, (_, expression) => sample(expression)))
      .filter((message) => translateApiMessage(message) === null)
    expect(missing).toEqual([])
  })
})

describe("localizeApiError", () => {
  const fallback = { zh: "儲存失敗", en: "Failed to save" }

  it("keeps the original Chinese message in the Chinese interface", () => {
    expect(localizeApiError({ error: "課程不存在" }, "zh-Hant", fallback)).toBe("課程不存在")
    expect(localizeApiError({}, "zh-Hant", fallback)).toBe("儲存失敗")
  })

  it("translates known messages and dynamic patterns in the English interface", () => {
    expect(localizeApiError({ error: "課程不存在" }, "en", fallback)).toBe("Course not found")
    expect(localizeApiError({ error: "網域格式不正確：bad domain" }, "en", fallback)).toBe(
      "Invalid domain format: bad domain"
    )
  })

  it("falls back to the error code hint, then to the caller's English text", () => {
    expect(
      localizeApiError({ error: "未登錄的新訊息", code: "TOKEN_INVALID" }, "en", fallback)
    ).toBe("The QR code is invalid or has expired")
    expect(localizeApiError({ error: "未登錄的新訊息" }, "en", fallback)).toBe("Failed to save")
    expect(localizeApiError(null, "en", fallback)).toBe("Failed to save")
  })

  it("shows messages that are already in English as they are", () => {
    expect(localizeApiError({ error: "Method Not Allowed" }, "en", fallback)).toBe(
      "Method Not Allowed"
    )
  })

  it("reads the message field when there is no error field", () => {
    expect(localizeApiError({ message: "Ragic 連線成功" }, "en", fallback)).toBe(
      "Connected to Ragic"
    )
  })
})

describe("localizeServerMessage", () => {
  it("never shows untranslated Chinese in the English interface", () => {
    const fallback = { zh: "此連線來源已被封鎖", en: "This connection source has been blocked" }
    expect(localizeServerMessage("自訂封鎖備註", "en", fallback)).toBe(fallback.en)
    expect(localizeServerMessage("此連線來源不在允許清單內", "en", fallback)).toBe(
      "This connection source is not on the allow list"
    )
    expect(localizeServerMessage(null, "zh-Hant", fallback)).toBe(fallback.zh)
  })
})
