// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  preferences: {
    t: (text: string) => text,
    apiErrorMessage: (_body: unknown, fallback: string) => fallback
  }
}))

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }))
vi.mock("@/components/shared/PreferencesProvider", () => ({
  usePreferences: () => mocks.preferences
}))

import { ExistingStudentPicker } from "@/components/admin/ExistingStudentPicker"

const fetchMock = vi.fn<typeof fetch>()

beforeEach(() => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  vi.stubGlobal("fetch", fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function completeSearchDelay() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300)
  })
}

describe("ExistingStudentPicker", () => {
  it("searches for and adds a student who has a one-character name and no student code", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({
        results: [{ id: "student-1", name: "葉", studentCode: null }],
        hasMore: false
      })
    )
    fetchMock.mockResolvedValueOnce(Response.json({}))
    render(<ExistingStudentPicker courseId="course-1" />)

    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "葉" } })
    await completeSearchDelay()
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/courses/course-1/students/search?q=${encodeURIComponent("葉")}`,
      expect.objectContaining({ signal: expect.anything() })
    )
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "student-1" } })
    const add = screen.getByRole("button", { name: "加入課程" })
    expect(add).toBeEnabled()

    await act(async () => {
      fireEvent.click(add)
    })
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/courses/course-1/students",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ studentId: "student-1" }) })
    )
  })

  it("prevents submitting a result from an earlier search", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({
        results: [{ id: "student-1", name: "陳同學", studentCode: null }],
        hasMore: false
      })
    )
    fetchMock.mockResolvedValueOnce(
      Response.json({
        results: [{ id: "student-2", name: "林同學", studentCode: null }],
        hasMore: false
      })
    )
    render(<ExistingStudentPicker courseId="course-1" />)
    const search = screen.getByRole("searchbox")
    const selection = screen.getByRole("combobox")
    const add = screen.getByRole("button", { name: "加入課程" })
    fireEvent.change(search, { target: { value: "陳同學" } })
    await completeSearchDelay()
    fireEvent.change(selection, { target: { value: "student-1" } })
    expect(add).toBeEnabled()

    fireEvent.change(search, { target: { value: "林同學" } })

    expect(selection).toBeDisabled()
    expect(screen.queryByRole("option", { name: "陳同學" })).not.toBeInTheDocument()
    expect(add).toBeDisabled()

    await completeSearchDelay()
    expect(screen.getByRole("option", { name: "林同學" })).toBeInTheDocument()
    expect(selection).toBeEnabled()
    expect(add).toBeDisabled()
  })
})
