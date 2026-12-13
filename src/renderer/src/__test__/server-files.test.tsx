import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, test, vi } from "vitest"
import { useStore } from "zustand"
import { QuickEditor } from "../components/QuickEditor"
import { createServerFiles } from "../stores/serverFiles"
import type { FileEntry } from "@shared/types"

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
})

test("typing only updates Quick Editor and drafts survive switching tabs", async () => {
    vi.stubGlobal("context", { readServerFile: async () => ({ success: true, content: "old" }) })
    const store = createServerFiles("a")
    await store.getState().open("server.properties")
    let renders = 0
    function FileTab() {
        const path = useStore(store, state => state.editor.path)
        const listing = useStore(store, state => state.listing)
        renders++
        return <><span>{listing.currentPath}/{path}</span><QuickEditor store={store} /></>
    }
    const view = render(<FileTab />)
    const input = screen.getByRole("textbox", { name: "Edit server.properties" })
    const before = renders
    for (let i = 1; i <= 100; i++) fireEvent.change(input, { target: { value: "draft " + i } })
    expect(renders).toBe(before)
    view.unmount()
    render(<FileTab />)
    expect(screen.getByText("Unsaved changes")).toBeTruthy()
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("draft 100")
    expect(createServerFiles("b").getState().editor.content).toBe("")
})

test("only the latest read and folder request can change what is displayed", async () => {
    let finishRead!: (value: { success: boolean, content: string }) => void
    let finishList!: (value: FileEntry[]) => void
    const readServerFile = vi.fn().mockReturnValueOnce(new Promise(resolve => { finishRead = resolve }))
        .mockResolvedValueOnce({ success: true, content: "new" })
    const listServerFiles = vi.fn().mockReturnValueOnce(new Promise(resolve => { finishList = resolve }))
        .mockResolvedValueOnce([])
    vi.stubGlobal("context", { readServerFile, listServerFiles })
    const store = createServerFiles("a")
    const { list, open } = store.getState()
    const old = Promise.all([list("first"), open("first/a.txt")])
    await Promise.all([list("second"), open("second/b.txt")])
    finishList([])
    finishRead({ success: true, content: "stale" })
    await old
    expect(store.getState().editor).toMatchObject({ path: "second/b.txt", content: "new", loading: false })
    expect(store.getState().listing).toMatchObject({ currentPath: "second", filesLoading: false })
    await open("second/plugin.jar")
    expect(readServerFile).toHaveBeenCalledTimes(2)
    store.getState().forget("second")
    expect(store.getState().editor.path).toBeNull()
})

test("an older save cannot mark newer text as saved or navigate back to a previous directory", async () => {
    let finish!: (value: { success: boolean }) => void
    const writeServerFile = vi.fn().mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
        .mockRejectedValueOnce(new Error("disk full"))
        .mockResolvedValueOnce({ success: true })
    const listServerFiles = vi.fn().mockResolvedValue([])
    vi.stubGlobal("context", { readServerFile: async () => ({ success: true, content: "" }), writeServerFile, listServerFiles })
    const store = createServerFiles("a")
    const { list, open, edit, save } = store.getState()
    await open("server.properties")
    edit("first")
    const saving = save()
    edit("second")
    await save()
    expect(writeServerFile).toHaveBeenCalledOnce()
    expect(writeServerFile).toHaveBeenCalledWith("a", "server.properties", "first")
    await list("plugins")
    finish({ success: true })
    await saving
    expect(store.getState().editor).toMatchObject({ dirty: true, content: "second", saving: false })
    expect(listServerFiles).toHaveBeenCalledOnce()
    await save()
    expect(store.getState().editor.error).toContain("server.properties")
    expect(store.getState().editor).toMatchObject({ dirty: true, content: "second", saving: false })
    await save()
    expect(store.getState().editor).toMatchObject({ dirty: false, error: null })
    expect(listServerFiles).toHaveBeenLastCalledWith("a", "plugins")
})

test("cancelled switches and failed reads preserve drafts and allow retries", async () => {
    const readServerFile = vi.fn().mockResolvedValueOnce({ success: true, content: "" })
        .mockRejectedValueOnce(new Error("unavailable"))
    vi.stubGlobal("context", { readServerFile, listServerFiles: async () => { throw new Error("offline") } })
    vi.stubGlobal("confirm", vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true))
    const store = createServerFiles("a")
    const { open, edit, list } = store.getState()
    await open("a.txt")
    edit("keep me")
    await open("b.txt")
    expect(readServerFile).toHaveBeenCalledOnce()
    await act(async () => { await Promise.all([open("b.txt"), list("plugins")]) })
    expect(store.getState().editor).toMatchObject({ path: "a.txt", content: "keep me", dirty: true, loading: false })
    expect(store.getState().listing.filesLoading).toBe(false)
    expect(store.getState().listing.error).toContain("Refresh")
})
