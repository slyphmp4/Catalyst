import { afterEach, expect, test, vi } from "vitest"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import type { ServerRecord } from "@shared/types"
import { VelocityNetworkTab } from "../components/VelocityNetworkTab"
import { useServerStore } from "../stores/serverStore"

const backend: ServerRecord = {
  id: "purpur", name: "Vanilla", framework: "Purpur", version: "1.21.1", serverPath: "purpur",
  players: "0/20", status: "Offline", ramMB: 1024, createdAt: "2026-01-01",
}
const proxy = { ...backend, id: "proxy", name: "Proxy", framework: "Velocity" }
afterEach(() => {
  cleanup()
  useServerStore.setState(useServerStore.getInitialState(), true)
  vi.unstubAllGlobals()
})

test("offers an explicit retry only for the selected live tunnel and refreshes the link", async () => {
  const changeVelocityNetwork = vi.fn()
    .mockResolvedValueOnce({ success: false, code: "BACKEND_TUNNEL_ACTIVE", error: "ngrok is running." })
    .mockResolvedValueOnce({ success: true })
  const attached = { ...backend, proxyLink: { proxyId: proxy.id, alias: "vanilla", primary: true, port: 25566 } }
  const getServers = vi.fn().mockResolvedValueOnce([proxy, backend]).mockResolvedValueOnce([proxy, attached])
  vi.stubGlobal("context", { changeVelocityNetwork, getServers })
  useServerStore.setState({ servers: [proxy, backend], loaded: true })
  render(<MemoryRouter><VelocityNetworkTab proxyId={proxy.id} /></MemoryRouter>)
  fireEvent.click(screen.getByRole("button", { name: "Connect" }))
  const confirm = await screen.findByRole("button", { name: "Stop tunnel & connect" })
  expect(changeVelocityNetwork).toHaveBeenCalledTimes(1)
  expect(changeVelocityNetwork).toHaveBeenCalledWith(proxy.id, { type: "attach", backendId: backend.id })
  expect(screen.getByRole("alert").textContent).toContain("public address")
  fireEvent.click(confirm)
  await screen.findByText("Default")
  expect(changeVelocityNetwork).toHaveBeenLastCalledWith(proxy.id, { type: "attach", backendId: backend.id, stopTunnel: true })
  expect(screen.queryByRole("alert")).toBeNull()
})

test("keeps running and unsupported servers disabled and explains why", () => {
  useServerStore.setState({ servers: [proxy, { ...backend, status: "Online" },
    { ...backend, id: "another", framework: "Vanilla" }], loaded: true })
  render(<MemoryRouter><VelocityNetworkTab proxyId={proxy.id} /></MemoryRouter>)
  expect(screen.getAllByRole("button", { name: "Connect" }).every(button => button.hasAttribute("disabled"))).toBe(true)
  expect(screen.getByText(/Stop this server/)).toBeTruthy()
  expect(screen.getByText(/Paper and Purpur/)).toBeTruthy()
})
