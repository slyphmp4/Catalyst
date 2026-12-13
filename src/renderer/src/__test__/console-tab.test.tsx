import { afterEach, expect, test, vi } from "vitest"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ConsoleBatch } from "@shared/console"
import { ConsoleTab } from "../components/ConsoleTab"

const batch = (...texts: string[]): ConsoleBatch => ({
  cursor: texts.length,
  lines: texts.map(text => ({ timestamp: "same", text, type: "stdout" })),
})
const pending = () => new Promise<ConsoleBatch | null>(() => {})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

test("drops stale log replies and command drafts when switching servers", async () => {
  let finish!: (value: ConsoleBatch) => void
  const readConsole = vi.fn().mockReturnValueOnce(new Promise<ConsoleBatch>(resolve => { finish = resolve }))
    .mockResolvedValueOnce(batch("current", "current")).mockImplementation(pending)
  const releaseConsole = vi.fn(async () => {})
  vi.stubGlobal("context", { readConsole, releaseConsole })
  const view = render(<ConsoleTab serverId="a" isOnline />)
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "draft" } })
  view.rerender(<ConsoleTab serverId="b" isOnline />)
  expect(await screen.findAllByText("current")).toHaveLength(2)
  await act(async () => { finish(batch("old")) })
  expect(screen.queryByText("old")).toBeNull()
  expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("")
  expect(releaseConsole).toHaveBeenCalledWith(readConsole.mock.calls[0][1])
  expect(readConsole).toHaveBeenLastCalledWith("b", expect.any(Number), 2)
  view.unmount()
  expect(releaseConsole).toHaveBeenCalledTimes(2)
})

test("pauses when scrolling up, resumes from the cursor and keeps the list at 300", async () => {
  const snapshot = batch(...Array.from({ length: 300 }, (_, i) => "Line " + i))
  const readConsole = vi.fn().mockResolvedValueOnce(snapshot).mockImplementation(pending)
  const releaseConsole = vi.fn(async () => {})
  vi.stubGlobal("context", { readConsole, releaseConsole })
  render(<ConsoleTab serverId="a" isOnline />)
  const last = await screen.findByText("Line 299")
  const list = last.closest('[style*="overflow: auto"]') as HTMLElement
  Object.defineProperties(list, { scrollHeight: { value: 6000 }, clientHeight: { value: 388 } })
  fireEvent.scroll(list, { target: { scrollTop: 50 } })
  const resume = await screen.findByRole("button", { name: "Jump to latest" })
  expect(releaseConsole).toHaveBeenCalledTimes(1)
  readConsole.mockResolvedValueOnce({ ...batch("Line 300"), cursor: 301 })
  fireEvent.click(resume)
  await screen.findByText("Line 300")
  expect(readConsole.mock.calls[2]).toEqual(["a", expect.any(Number), 300])
  expect(list.firstElementChild?.getAttribute("style")).toContain("6000px")
  expect(list.scrollTop).toBe(5612)
})

test("only echoes accepted commands, retains rejected input and retries lost reads on request", async () => {
  const readConsole = vi.fn().mockRejectedValueOnce(new Error("offline")).mockImplementation(pending)
  const sendCommand = vi.fn().mockResolvedValueOnce({ success: false, error: "Server stopped" })
    .mockResolvedValueOnce({ success: true })
  vi.stubGlobal("context", { readConsole, sendCommand, releaseConsole: async () => {} })
  render(<ConsoleTab serverId="a" isOnline />)
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }))
  await waitFor(() => expect(readConsole).toHaveBeenCalledTimes(2))
  const input = screen.getByRole("textbox") as HTMLInputElement
  const send = screen.getByRole("button", { name: "Send command" })
  fireEvent.change(input, { target: { value: "list" } })
  fireEvent.click(send)
  await screen.findByText("Server stopped")
  expect(input.value).toBe("list")
  expect(screen.queryByText("> list")).toBeNull()
  fireEvent.click(send)
  await screen.findByText("> list")
  expect(input.value).toBe("")
  expect(sendCommand).toHaveBeenLastCalledWith("a", "list")
})
