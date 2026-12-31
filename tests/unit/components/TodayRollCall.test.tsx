// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { SessionControls } from "@/components/admin/SessionControls"
import { TodayRollCall } from "@/components/admin/TodayRollCall"
import { tallyRollCall } from "@/lib/rollcall-summary"

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock("@/components/shared/PreferencesProvider", () => ({
  usePreferences: () => ({ locale: "zh-Hant", t: (zh: string) => zh })
}))
vi.mock("@/components/shared/ToastProvider", () => ({ useToast: () => ({ showToast: vi.fn() }) }))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

it("keeps two test courses independent, shows the breakdown and never sends test data", () => {
  const request = vi.fn()
  vi.stubGlobal("fetch", request)
  render(<TodayRollCall account="owner" courses={[]} isAdmin canEdit />)
  const add = screen.getByRole("button", { name: /新增測試課程/ })
  fireEvent.click(add)
  fireEvent.click(add)
  const [first, second] = screen.getAllByRole("article").map((article) => within(article))
  for (const card of [first, second]) fireEvent.click(card.getByText("開始測試點名"))
  for (const time of ["09:10:00", "09:11:00"]) {
    fireEvent.change(first.getByLabelText("簽到時間"), { target: { value: time } })
    fireEvent.click(first.getByText("模擬簽到"))
  }
  expect(first.getByText("準時 1")).toBeVisible()
  expect(first.getByText("遲到 1")).toBeVisible()
  expect(first.getByText("未簽到 1")).toBeVisible()
  fireEvent.change(first.getAllByRole("combobox")[2], { target: { value: "leave" } })
  expect(first.getByText("請假 1")).toBeVisible()
  expect(first.getByText("實到 2 / 3 · 67%")).toBeVisible()
  expect(second.getByText("未簽到 3")).toBeVisible()
  expect(request).not.toHaveBeenCalled()
})

it("reflects a correction to a closed roll call without an active stream", () => {
  const props = {
    sessionId: "closed",
    initialStatus: "closed",
    initialQrCodeValiditySeconds: 15,
    sessionOpenedAt: "2026-12-31T01:00:00Z",
    autoExpireMinutes: 10
  }
  const { rerender } = render(<SessionControls {...props} initialCounts={tallyRollCall([], 2)} />)
  expect(screen.getByText("待核對 2")).toBeVisible()
  rerender(
    <SessionControls
      {...props}
      initialCounts={tallyRollCall([{ status: "leave" }, { status: "late" }], 2)}
    />
  )
  expect(screen.getByText("請假 1")).toBeVisible()
  expect(screen.getByText("待核對 0")).toBeVisible()
  expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50")
})
