// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  preferences: {
    t: (text: string) => text,
    apiErrorMessage: (_body: unknown, fallback: string) => fallback
  }
}))

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }))
vi.mock("@/components/shared/PreferencesProvider", () => ({
  usePreferences: () => mocks.preferences
}))

import { OpenSessionForm } from "@/components/admin/OpenSessionForm"

const fetchMock = vi.fn<typeof fetch>()
const COURSE_ID = "course-1"
const SETTINGS_KEY = `rollcall:advancedSettings:${COURSE_ID}`
const MIGRATION_FLAG_KEY = `rollcall:graceDefaultMigrated:${COURSE_ID}`

function seedSettings(gracePeriodSeconds: number) {
  window.localStorage.setItem(
    SETTINGS_KEY,
    JSON.stringify({ autoExpireMinutes: 90, qrCodeValiditySeconds: 15, gracePeriodSeconds })
  )
}

function graceInput() {
  return screen.getByLabelText("登入寬限") as HTMLInputElement
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal("fetch", fetchMock)
  window.localStorage.clear()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe("OpenSessionForm grace default migration", () => {
  it("migrates a stored old default of 60 to 5 once and records the flag", () => {
    seedSettings(60)

    render(<OpenSessionForm courseId={COURSE_ID} defaultStartTime="09:00" />)

    expect(graceInput().value).toBe("5")
    expect(window.localStorage.getItem(MIGRATION_FLAG_KEY)).toBe("1")
    expect(JSON.parse(window.localStorage.getItem(SETTINGS_KEY) ?? "{}")).toMatchObject({
      gracePeriodSeconds: 5
    })
  })

  it("keeps a deliberately chosen 60 once the migration flag is set", () => {
    seedSettings(60)
    window.localStorage.setItem(MIGRATION_FLAG_KEY, "1")

    render(<OpenSessionForm courseId={COURSE_ID} defaultStartTime="09:00" />)

    expect(graceInput().value).toBe("60")
    expect(JSON.parse(window.localStorage.getItem(SETTINGS_KEY) ?? "{}")).toMatchObject({
      gracePeriodSeconds: 60
    })
  })

  it("leaves other saved grace values untouched", () => {
    seedSettings(30)

    render(<OpenSessionForm courseId={COURSE_ID} defaultStartTime="09:00" />)

    expect(graceInput().value).toBe("30")
    expect(window.localStorage.getItem(MIGRATION_FLAG_KEY)).toBeNull()
  })
})

describe("OpenSessionForm grace validation", () => {
  it("rejects a grace value above 120 on the client before calling the server", async () => {
    render(<OpenSessionForm courseId={COURSE_ID} defaultStartTime="09:00" />)

    fireEvent.change(graceInput(), { target: { value: "999" } })
    // 直接送 submit 事件：input 的 max={120} 會讓瀏覽器在互動提交前先擋下，
    // 進不到 onSubmit；這裡測的是 onSubmit 內與 zod max(120) 一致的第二道檢查。
    const form = document.querySelector("form")
    if (!form) throw new Error("expected a form element")
    fireEvent.submit(form)

    expect(await screen.findByText("QR 寬限秒數不可超過 120 秒")).toBeTruthy()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("submits the default grace of 5 when untouched", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ id: "session-1" })
    } as Response)

    render(<OpenSessionForm courseId={COURSE_ID} defaultStartTime="09:00" />)

    fireEvent.click(screen.getByRole("button", { name: "建立並顯示 QR Code" }))

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body ?? "{}"))
    expect(body.gracePeriodSeconds).toBe(5)
  })
})
