import { createStore } from "zustand/vanilla"
import type { FileEntry } from "@shared/types"

const textExtensions = new Set([
    ".txt", ".json", ".yml", ".yaml", ".properties", ".log", ".md", ".toml", ".sh", ".bat", ".xml", ".ini", ".cfg", ".conf",
])
const binaryExtensions = new Set([".jar", ".zip", ".exe", ".dat", ".lock", ".gz", ".tar"])

interface Editor {
    path: string | null
    meta: FileEntry | null
    content: string
    loading: boolean
    saving: boolean
    dirty: boolean
    error: string | null
}

interface FileState {
    listing: { files: FileEntry[], currentPath: string, filesLoading: boolean, error: string | null }
    editor: Editor
    list: (path?: string) => Promise<void>
    open: (path: string, entry?: FileEntry) => Promise<void>
    edit: (content: string) => void
    save: () => Promise<void>
    forget: (path: string) => void
}

const emptyEditor: Editor = {
    path: null, meta: null, content: "", loading: false, saving: false, dirty: false, error: null,
}

// Owned by one server view, so tab switches keep drafts and other servers cannot inherit them.
export function createServerFiles(id: string) {
    let listRequest = 0
    let readRequest = 0
    let revision = 0
    return createStore<FileState>((set, get) => {
        function update(patch: Partial<Editor>) {
            set(state => ({ editor: { ...state.editor, ...patch } }))
        }
        return {
            listing: { files: [], currentPath: "", filesLoading: false, error: null },
            editor: emptyEditor,
            async list(path = "") {
                const request = ++listRequest
                set(state => ({ listing: { ...state.listing, filesLoading: true, error: null } }))
                try {
                    const files = await window.context.listServerFiles(id, path)
                    if (listRequest === request) {
                        set({ listing: { files, currentPath: path, filesLoading: false, error: null } })
                    }
                } catch {
                    if (listRequest === request) set(state => ({
                        listing: { ...state.listing, filesLoading: false, error: "Could not read the folder. Refresh to retry." },
                    }))
                }
            },
            async open(path, entry) {
                const editor = get().editor
                const filename = path.split("/").pop() ?? ""
                const ext = filename.slice(filename.lastIndexOf(".")).toLowerCase()
                if (binaryExtensions.has(ext)) {
                    update({ error: "Cannot open binary files in the editor." })
                    return
                }
                if (filename.includes(".") && !textExtensions.has(ext) &&
                    !window.confirm("This file type might not be text. Open anyway?")) return
                if (editor.dirty && !window.confirm("Discard unsaved changes in " + editor.path + "?")) return

                const request = ++readRequest
                update({ loading: true, error: null })
                try {
                    const result = await window.context.readServerFile(id, path)
                    if (request !== readRequest) return
                    if (!result.success) {
                        update({ error: result.error || "Unable to read file" })
                        return
                    }
                    revision++
                    update({ path, meta: entry ?? null, content: result.content ?? "", dirty: false, error: null })
                } catch {
                    if (request === readRequest) update({ error: "Unable to read file" })
                } finally {
                    if (request === readRequest) update({ loading: false })
                }
            },
            edit(content) {
                revision++
                update({ content, dirty: true })
            },
            async save() {
                const { path, content, saving, loading, dirty } = get().editor
                if (!path || saving || loading || !dirty) return
                const savedRevision = revision
                const folder = listRequest
                update({ saving: true, error: null })
                try {
                    const result = await window.context.writeServerFile(id, path, content)
                    if (!result.success) {
                        update({ error: result.error || "Unable to save " + path })
                        return
                    }
                    if (revision === savedRevision) update({ dirty: false })
                    if (folder === listRequest && !get().listing.filesLoading) void get().list(get().listing.currentPath)
                } catch {
                    update({ error: "Could not confirm the save of " + path + ". Check the file before retrying." })
                } finally {
                    update({ saving: false })
                }
            },
            forget(path) {
                readRequest++
                const selected = get().editor.path
                if (selected === path || selected?.startsWith(path + "/")) {
                    revision++
                    set({ editor: emptyEditor })
                } else if (get().editor.loading) update({ loading: false })
            },
        }
    })
}

export type ServerFiles = ReturnType<typeof createServerFiles>
