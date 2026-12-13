import { afterEach, expect, test, vi } from "vitest"
import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { cacheProject, useModrinthContent } from "../hooks/useModrinthContent"
import type { ModrinthSearchResult } from "@shared/types"

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
})

test("loads Content on demand, handles an empty page and retries errors only on request", async () => {
    const searchModrinth = vi.fn().mockResolvedValueOnce({ hits: [], totalHits: 0 })
        .mockRejectedValueOnce(new Error("network unavailable"))
        .mockResolvedValueOnce({ hits: [{ projectId: "proxy", categories: ["velocity"] }, { categories: ["paper"] }], totalHits: 2 })
    const listModrinthInstalls = vi.fn().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValue([])
    vi.stubGlobal("context", { searchModrinth, listModrinthInstalls })
    const { result, rerender } = renderHook(active => useModrinthContent("a", "Velocity", "4", active), { initialProps: false })
    expect(listModrinthInstalls).not.toHaveBeenCalled()
    expect(searchModrinth).not.toHaveBeenCalled()
    rerender(true)
    await waitFor(() => expect(result.current.modrinthLoading).toBe(false))
    expect(result.current.installsError).toContain("Refresh")
    rerender(false)
    rerender(true)
    expect(searchModrinth).toHaveBeenCalledOnce()
    expect(listModrinthInstalls).toHaveBeenCalledOnce()
    await act(async () => { await result.current.handleSearchModrinth() })
    expect(result.current.modrinthError).toBe("network unavailable")
    expect(searchModrinth).toHaveBeenCalledTimes(2)
    await act(async () => {
        await result.current.handleSearchModrinth()
        await result.current.loadModrinthInstalls()
    })
    expect(result.current.installsError).toBeNull()
    expect(result.current.modrinthResults.map(hit => hit.projectId)).toEqual(["proxy"])
    expect(searchModrinth).toHaveBeenLastCalledWith(expect.objectContaining({ loader: "velocity", gameVersion: undefined }))
})

test("a superseded result cannot replace the current page or change its loading state", async () => {
    let finish!: (value: ModrinthSearchResult) => void
    const searchModrinth = vi.fn().mockReturnValueOnce(new Promise<ModrinthSearchResult>(resolve => { finish = resolve }))
        .mockResolvedValueOnce({ hits: [{ projectId: "new" }], totalHits: 1 })
    vi.stubGlobal("context", { searchModrinth, listModrinthInstalls: async () => [] })
    const { result } = renderHook(() => useModrinthContent("a", "Purpur", "1.21.1", true))
    await act(async () => { await result.current.handleSearchModrinth() })
    expect(searchModrinth).toHaveBeenCalledOnce()
    act(() => result.current.setModrinthQuery("new"))
    await act(async () => { await result.current.handleSearchModrinth() })
    await act(async () => { finish({ hits: [], totalHits: 0 }) })
    expect(result.current.modrinthResults[0].projectId).toBe("new")
    expect(result.current.modrinthLoading).toBe(false)
    expect(searchModrinth).toHaveBeenCalledTimes(2)
})

test("evicts old project data instead of retaining every hover", () => {
    const cache = new Map<string, number>()
    for (let i = 0; i < 1000; i++) cacheProject(cache, String(i), i)
    expect(cache.size).toBe(40)
    expect(cache.has("959")).toBe(false)
    expect(cache.get("999")).toBe(999)
})
