import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card"
import type { ServerRecord } from "@shared/types"

export function CardboardSettings({ server, onUpdated }: { server: ServerRecord; onUpdated: () => Promise<void> }) {
    const [busy, setBusy] = useState(false)
    const [message, setMessage] = useState("")
    const [error, setError] = useState("")
    const info = server.cardboard
    const offline = server.status === "Offline"

    async function apply(action: "update" | "rollback") {
        if (busy || !offline) return
        setBusy(true)
        setMessage("")
        setError("")
        try {
            const result = await window.context.updateCardboard(server.id, action)
            if (!result.success) throw new Error(result.error || "Could not change components")
            await onUpdated()
            setMessage(!result.changed ? "No compatible component updates available." :
                action === "rollback" ? "Previous components restored." : "Updated. The previous components are available for rollback.")
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : "Could not change components")
        } finally {
            setBusy(false)
        }
    }

    return <Card>
        <CardHeader>
            <CardTitle>Cardboard</CardTitle>
            <CardDescription>
                Minecraft {server.version}{info && (info.source === "fork" ? " · slyphmp4 / Cardboard" : " · CardboardPowered")}
            </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
            {!info ? <p role="alert" className="text-sm text-destructive">Component data is missing or damaged. Restore a server backup before starting.</p> : <>
                <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                    {[["Fabric Loader", server.fabricLoaderVersion], ["Fabric API", info.api], ["Cardboard", info.version], ["iCommon", info.common || "Not required"]]
                        .map(([name, version]) => <div key={name} className="space-y-1">
                            <dt className="text-xs text-muted-foreground">{name}</dt>
                            <dd className="break-all font-data text-sm">{version}</dd>
                        </div>)}
                </dl>
                <p className="text-xs leading-relaxed text-muted-foreground">
                    {offline ? "Updates keep the current Minecraft version. Rollback restores system components only. Back up your world before updating." :
                        "Stop the server to update or restore its components."}
                </p>
                <div className="flex flex-wrap gap-2">
                    <Button size="sm" disabled={busy || !offline} onClick={() => void apply("update")}>
                        {busy ? "Checking components…" : "Update components"}
                    </Button>
                    {info.rollback && <Button size="sm" variant="outline" disabled={busy || !offline} onClick={() => void apply("rollback")}>
                        Roll back · {info.rollback}
                    </Button>}
                </div>
                {message && <p role="status" className="text-sm text-muted-foreground">{message}</p>}
                {error && <p role="alert" className="break-words text-sm text-destructive">{error}</p>}
            </>}
        </CardContent>
    </Card>
}
