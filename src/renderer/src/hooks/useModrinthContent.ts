import { supportsCardboardTarget } from "@shared/cardboard-policy"
import { useCallback, useEffect, useRef, useState } from "react"
import { supportsServer } from "@shared/modrinth-server-policy"
import type { ModrinthInstallEntry, ModrinthSearchHit, ModrinthSearchParams } from "@shared/types"

const paper = { projectType: "plugin", loader: "paper", label: "Plugins" } as const
const catalogs = {
    Paper: paper,
    Purpur: paper,
    Velocity: { projectType: "plugin", loader: "velocity", label: "Plugins" },
    Fabric: { projectType: "mod", loader: "fabric", label: "Mods" },
    Forge: { projectType: "mod", loader: "forge", label: "Mods" },
} as const

// Hovering over results should not retain every description and version list for the session.
export function cacheProject<T>(cache: Map<string, T>, key: string, value: T) {
    cache.set(key, value)
    if (cache.size > 40) cache.delete(cache.keys().next().value!)
}

const hybridPlugins = { projectType: "plugin", loader: "cardboard", label: "Plugins" } as const

export function useModrinthContent(id: string, framework: string, version: string, active: boolean) {
    const [contentType, setContentType] = useState<"mod" | "plugin">("mod")
    const hybrid = framework === "Cardboard"
    const plugins = hybrid && contentType === "plugin"
    const primary = useCatalog(id, framework, version, active && !plugins, false)
    const secondary = useCatalog(id, framework, version, active && plugins, true)
    return { ...(plugins ? secondary : primary), contentType, setContentType }
}

function useCatalog(id: string, framework: string, version: string, active: boolean, plugins: boolean) {
    const hybrid = framework === "Cardboard"
    const modrinthContext = hybrid ? (plugins ? hybridPlugins : catalogs.Fabric)
        : Object.hasOwn(catalogs, framework) ? catalogs[framework as keyof typeof catalogs] : null
    const [conflicts, setConflicts] = useState<string[]>([])
    const [modrinthQuery, setModrinthQuery] = useState("")
    const [modrinthResults, setModrinthResults] = useState<ModrinthSearchHit[]>([])
    const [modrinthTotalHits, setModrinthTotalHits] = useState(0)
    const [modrinthSort, setModrinthSort] = useState<NonNullable<ModrinthSearchParams["sort"]>>("relevance")
    const [modrinthPage, setModrinthPage] = useState(0)
    const [modrinthLoading, setModrinthLoading] = useState(false)
    const [modrinthError, setModrinthError] = useState<string | null>(null)
    const [modrinthInstalls, setModrinthInstalls] = useState<ModrinthInstallEntry[]>([])
    const [modrinthInstallsLoading, setModrinthInstallsLoading] = useState(false)
    const [installsError, setInstallsError] = useState<string | null>(null)
    const opened = useRef("")
    const installsRequest = useRef(0)
    const currentSearch = useRef<{ key: string } | null>(null)

    const loadModrinthInstalls = useCallback(async () => {
        if (!modrinthContext) return
        const request = ++installsRequest.current
        setModrinthInstallsLoading(true)
        setInstallsError(null)
        try {
            const installs = await window.context.listModrinthInstalls(id, modrinthContext.projectType)
            if (request === installsRequest.current) setModrinthInstalls(installs)
        } catch {
            if (request === installsRequest.current) setInstallsError("Could not load installed content. Refresh to retry.")
        } finally {
            if (request === installsRequest.current) setModrinthInstallsLoading(false)
        }
    }, [id, modrinthContext])

    const handleSearchModrinth = useCallback(async (page = 0, sort = modrinthSort) => {
        if (!modrinthContext) return
        const params: ModrinthSearchParams = {
            query: modrinthQuery.trim(),
            projectType: modrinthContext.projectType,
            loader: modrinthContext.loader,
            gameVersion: framework === "Velocity" ? undefined : version,
            limit: 20,
            offset: page * 20,
            sort,
            ...(hybrid ? { serverId: id } : {}),
        }
        const request = { key: JSON.stringify([id, params]) }
        if (currentSearch.current?.key === request.key) return
        currentSearch.current = request
        setModrinthLoading(true)
        setModrinthError(null)
        try {
            const result = await window.context.searchModrinth(params)
            if (currentSearch.current !== request) return
            setConflicts(result.conflicts ?? [])
            setModrinthPage(page)
            setModrinthResults(result.hits.filter(hit =>
                (!hybrid || (supportsServer(hit.serverSide) && supportsCardboardTarget(modrinthContext.projectType, hit.categories))) &&
                (modrinthContext.projectType !== "mod" || supportsServer(hit.serverSide)) &&
                (modrinthContext.loader !== "velocity" || hit.categories?.includes("velocity"))
            ))
            setModrinthTotalHits(result.totalHits)
        } catch (error) {
            if (currentSearch.current === request) {
                setModrinthError(error instanceof Error ? error.message : "Search failed")
            }
        } finally {
            if (currentSearch.current === request) {
                setModrinthLoading(false)
                currentSearch.current = null
            }
        }
    }, [framework, hybrid, id, modrinthContext, modrinthQuery, modrinthSort, version])

    // Empty results and failed searches are settled states. Retry only on an explicit search.
    useEffect(() => {
        if (!active || !modrinthContext) return
        const key = JSON.stringify([id, framework, version])
        if (opened.current === key) return
        opened.current = key
        void loadModrinthInstalls()
        void handleSearchModrinth()
    }, [active, framework, id, version, modrinthContext, loadModrinthInstalls, handleSearchModrinth])

    return {
        conflicts, modrinthContext, modrinthQuery, setModrinthQuery, modrinthResults, modrinthTotalHits,
        modrinthSort, setModrinthSort, modrinthPage, modrinthLoading, modrinthError, handleSearchModrinth,
        modrinthInstalls, modrinthInstallsLoading, installsError, loadModrinthInstalls,
    }
}
