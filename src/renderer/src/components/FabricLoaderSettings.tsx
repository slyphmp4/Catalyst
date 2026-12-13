import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import type { FabricLoaderCatalog, ServerRecord } from "@shared/types"

export function FabricLoaderSettings({ server, onUpdated }: { server: ServerRecord; onUpdated: () => Promise<void> }) {
    const [catalog, setCatalog] = useState<FabricLoaderCatalog | null>(null)
    const [selection, setSelection] = useState("stable")
    const [busy, setBusy] = useState(false)
    const [message, setMessage] = useState("")
    const [confirm, setConfirm] = useState(false)
    const options = catalog?.versions ?? []
    const selected = selection === "stable" ? options.find(v => v.stable) : selection === "latest" ? options[0] : options.find(v => v.version === selection)
    const offline = server.status === "Offline"
    const canApply = offline && !busy && !catalog?.stale && !!selected && !!server.fabricLoaderVersion && selected.version !== server.fabricLoaderVersion

    async function load() {
        setBusy(true)
        setMessage("")
        setConfirm(false)
        try { setCatalog(await window.context.listFabricLoaders(server.version)) }
        catch (error) { setCatalog(null); setMessage(error instanceof Error ? error.message : "Could not load versions") }
        finally { setBusy(false) }
    }

    async function apply() {
        if (!canApply || !selected || !confirm) return
        setBusy(true)
        setMessage("")
        setConfirm(false)
        try {
            const result = await window.context.updateFabricLoader(server.id, selected.version)
            if (!result.success) { setMessage(result.error || "Update failed"); return }
            await onUpdated()
            setMessage("Fabric launcher updated. Previous launcher retained.")
        } catch (error) { setMessage(error instanceof Error ? error.message : "Update failed") }
        finally { setBusy(false) }
    }

    return <Card>
        <CardHeader>
            <CardTitle>Fabric Loader</CardTitle>
            <CardDescription>Manage the loader separately from Minecraft {server.version}. The world is not replaced.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
            <p className="text-sm">Installed: {server.fabricLoaderVersion || "Unknown launcher"}</p>
            {!offline && <p className="text-sm text-muted-foreground">Stop the server before changing the loader.</p>}
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void load()}>{busy ? "Working..." : "Load compatible versions"}</Button>
            {catalog && <>
                <Select value={selection} onValueChange={value => { setSelection(value); setConfirm(false) }} disabled={busy || catalog.stale}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent className="max-h-60">
                        <SelectItem value="stable" disabled={!options.some(v => v.stable)}>Stable (recommended)</SelectItem>
                        <SelectItem value="latest" disabled={!options.length}>Latest (includes prereleases)</SelectItem>
                        {options.map(v => <SelectItem key={v.version} value={v.version}>{v.version}{v.stable ? "" : " (prerelease)"}</SelectItem>)}
                    </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">{catalog.stale ? "Cached metadata only. Reload online before installing." : selected ? "Target: " + selected.version : "Select an available version."}</p>
                {!confirm ? <Button size="sm" disabled={!canApply} onClick={() => setConfirm(true)}>Change loader</Button>
                    : <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs">Switch to {selected?.version}? Back up the server first.</span>
                        <Button size="sm" disabled={!canApply} onClick={() => void apply()}>Confirm</Button>
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm(false)}>Cancel</Button>
                    </div>}
            </>}
            <p className="text-xs text-muted-foreground">Installed mods and nested dependencies are checked before changes. Ambiguous metadata, compatibility warnings and custom startup scripts require manual review.</p>
            {message && <p role="status" className="text-sm break-words">{message}</p>}
        </CardContent>
    </Card>
}
