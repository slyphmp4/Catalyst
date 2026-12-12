import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import type { AnalyticsSnapshot, AnalyticsSnapshotResult, GetAnalyticsSnapshotFn } from "@shared/types"
import { bindCanvasFrames } from "../components/dither-kit/canvas-frames"
import { SaveNotice } from "../components/ui/save-notice"
import { useAnalyticsSnapshot } from "../hooks/useAnalyticsSnapshot"
import { SettingsPage } from "../pages/SettingsPage"

beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(document, "hidden", "get").mockReturnValue(false)
})

afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
})

test("repeated saves restart one dismissal timer and allow time to read with mouse or keyboard", async () => {
    const message = { title: "Settings saved", description: "Changes apply on the next start.", dismissLabel: "Dismiss" }
    const dismiss = vi.fn()
    const view = render(<SaveNotice message={message} onDismiss={dismiss} />)
    const notice = screen.getByRole("status")
    expect(notice.parentElement).toBe(document.body)
    await act(() => vi.advanceTimersByTimeAsync(4000))
    view.rerender(<SaveNotice message={{ ...message }} onDismiss={dismiss} />)
    await act(() => vi.advanceTimersByTimeAsync(1000))
    fireEvent.mouseEnter(notice)
    await act(() => vi.advanceTimersByTimeAsync(6000))
    const button = screen.getByRole("button", { name: "Dismiss" })
    fireEvent.focus(button)
    fireEvent.mouseLeave(notice)
    await act(() => vi.advanceTimersByTimeAsync(6000))
    expect(dismiss).not.toHaveBeenCalled()
    fireEvent.blur(button)
    await act(() => vi.advanceTimersByTimeAsync(4500))
    expect(dismiss).toHaveBeenCalledTimes(1)
    view.unmount()
    expect(screen.queryByRole("status")).toBeNull()
})

test("manual dismissal and unmount leave no old timer", async () => {
    const dismiss = vi.fn()
    const message = { title: "Backup restored", description: "Бэкап_".repeat(50), dismissLabel: "Close" }
    const view = render(<SaveNotice message={message} onDismiss={dismiss} />)
    expect(screen.getByText(message.description)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Close" }))
    view.unmount()
    await act(() => vi.advanceTimersByTimeAsync(5000))
    expect(dismiss).toHaveBeenCalledTimes(1)
})

test("settled charts stop, coalesce hover invalidations, and resume after visibility changes", () => {
    vi.stubGlobal("IntersectionObserver", undefined)
    const frames: FrameRequestCallback[] = []
    const cancel = vi.fn()
    vi.stubGlobal("requestAnimationFrame", (paint: FrameRequestCallback) => frames.push(paint))
    vi.stubGlobal("cancelAnimationFrame", cancel)
    const wake = { current: null as (() => void) | null }
    const draw = vi.fn().mockReturnValueOnce(true).mockReturnValue(false)
    const dispose = bindCanvasFrames(document.createElement("canvas"), wake, draw)
    frames.shift()!(0)
    frames.shift()!(16)
    expect(frames).toHaveLength(0)
    wake.current!()
    wake.current!()
    expect(frames).toHaveLength(1)
    frames.shift()!(32)
    expect(draw).toHaveBeenCalledTimes(3)
    const visibility = vi.spyOn(document, "hidden", "get")
    visibility.mockReturnValue(true)
    wake.current!()
    expect(frames).toHaveLength(0)
    visibility.mockReturnValue(false)
    document.dispatchEvent(new Event("visibilitychange"))
    expect(frames).toHaveLength(1)
    dispose()
    expect(wake.current).toBeNull()
    expect(cancel).toHaveBeenCalledTimes(1)
    frames.shift()!(48)
    expect(draw).toHaveBeenCalledTimes(3)
})

test("polls only when visible, preserves last good data and clears it when disabled", async () => {
    const visibility = vi.spyOn(document, "hidden", "get").mockReturnValue(true)
    const data = { lastUpdated: new Date().toISOString() } as AnalyticsSnapshot
    const get = vi.fn<GetAnalyticsSnapshotFn>()
        .mockResolvedValueOnce({ success: true, revision: "a", data })
        .mockResolvedValueOnce({ success: false, error: "read-error" })
        .mockResolvedValueOnce({ success: true, revision: "a", unchanged: true })
        .mockResolvedValueOnce({ success: false, error: "analytics-disabled" })
    vi.stubGlobal("context", { getAnalyticsSnapshot: get })
    const { result, unmount } = renderHook(() => useAnalyticsSnapshot("meadow"))
    await act(() => vi.advanceTimersByTimeAsync(31000))
    expect(get).not.toHaveBeenCalled()
    visibility.mockReturnValue(false)
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")) })
    expect(result.current.data).toBe(data)
    expect(result.current.fresh).toBe(true)
    await act(() => vi.advanceTimersByTimeAsync(30000))
    expect(get).toHaveBeenLastCalledWith("meadow", "a")
    expect(result.current.data).toBe(data)
    expect(result.current.fresh).toBe(false)
    await act(() => vi.advanceTimersByTimeAsync(30000))
    expect(result.current.data).toBe(data)
    expect(result.current.issue).toBeNull()
    expect(result.current.fresh).toBe(false)
    await act(() => vi.advanceTimersByTimeAsync(30000))
    expect(result.current.data).toBeNull()
    expect(result.current.issue).toBe("analytics-disabled")
    unmount()
    await act(() => vi.advanceTimersByTimeAsync(30000))
    expect(get).toHaveBeenCalledTimes(4)
})

test("late reads cannot replace data from a newly selected server", async () => {
    let finish!: (value: AnalyticsSnapshotResult) => void
    const get = vi.fn<GetAnalyticsSnapshotFn>()
        .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
        .mockResolvedValueOnce({ success: false, error: "no-data" })
    vi.stubGlobal("context", { getAnalyticsSnapshot: get })
    const { result, rerender } = renderHook((id: string) => useAnalyticsSnapshot(id), { initialProps: "old" })
    await act(async () => { rerender("new") })
    await act(async () => { finish({ success: false, error: "read-error" }) })
    expect(result.current.issue).toBe("no-data")
})

test("failed validation leaves the ngrok dialog open for correction and only a successful save closes it", async () => {
    vi.useRealTimers()
    const configure = vi.fn().mockResolvedValue({ success: true })
    const validate = vi.fn().mockResolvedValueOnce({ valid: false, error: "Token rejected" })
        .mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ valid: true })
    vi.stubGlobal("context", {
        isNgrokEnabled: async () => true,
        getNgrokAuthtokenCensored: async () => null,
        getAppPreferences: async () => ({ askBeforeClose: true }),
        getAiAssistantSettings: async () => ({ enabled: false, provider: "openai", model: "", baseUrl: "" }),
        validateNgrokAuthtoken: validate,
        configureNgrokAuthtoken: configure,
    })
    render(<SettingsPage />)
    fireEvent.click(await screen.findByText("Connectivity"))
    fireEvent.click(screen.getByText("Change"))
    const field = screen.getByLabelText("New ngrok authtoken")
    fireEvent.change(field, { target: { value: "placeholder" } })
    fireEvent.click(screen.getByText("Save token"))
    expect((await screen.findByRole("alert")).textContent).toBe("Token rejected")
    expect(screen.getByRole("alertdialog").contains(field)).toBe(true)
    fireEvent.click(screen.getByText("Save token"))
    expect(await screen.findByText(/Could not verify or save/)).toBeTruthy()
    expect(configure).not.toHaveBeenCalled()
    fireEvent.change(field, { target: { value: "corrected" } })
    fireEvent.click(screen.getByText("Save token"))
    expect(await screen.findByText("Authtoken saved")).toBeTruthy()
    expect(configure).toHaveBeenCalledWith("corrected")
    expect(screen.queryByRole("alertdialog")).toBeNull()
})
