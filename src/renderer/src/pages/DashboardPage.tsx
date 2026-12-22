import { memo, useMemo } from "react"
import { useNavigate } from "react-router-dom"
import {
    Activity,
    ArrowUpRight,
    ChevronRight,
    Play,
    Plus,
    Server,
    Square,
} from "lucide-react"
import { Link2 } from "lucide-react"
import type { ServerRecord, ServerStats } from "@shared/types"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { RadialGauge } from "@/components/ui/radial-gauge"
import { AnimatedNumber } from "@/components/ui/animated-number"
import { useServerStore, type ServerEvent } from "@/stores/serverStore"
import catalystIcon from "../../../../resources/icon.png"

function parsePlayers(value: string | undefined) {
    const match = value?.match(/(\d+)\s*\/\s*(\d+)/)
    return {
        current: match ? Number(match[1]) : 0,
        max: match ? Number(match[2]) : 0,
    }
}

function formatRam(mb: number) {
    if (mb >= 1024) {
        const gb = mb / 1024
        return `${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB`
    }
    return `${mb} MB`
}

function timeAgo(timestamp: number) {
    const seconds = Math.floor((Date.now() - timestamp) / 1000)
    if (seconds < 60) return "just now"
    const minutes = Math.floor(seconds / 60)
    if (minutes < 60) return `${minutes}m ago`
    const hours = Math.floor(minutes / 60)
    return `${hours}h ago`
}

function HeroStat({
    label,
    value,
    format,
    active,
}: {
    label: string
    value: number
    format?: (v: number) => string
    active?: boolean
}) {
    return (
        <div className="min-w-[110px]">
            <div className="text-[12.5px] text-muted-foreground">{label}</div>
            <div className="mt-1 flex items-start gap-0.5">
                <AnimatedNumber
                    value={value}
                    format={format}
                    className={`font-data text-[34px] font-medium leading-none tracking-tight ${
                        active ? "text-primary" : "text-foreground"
                    }`}
                />
                <ArrowUpRight
                    className={`mt-0.5 h-4 w-4 ${active ? "text-primary" : "text-muted-foreground/50"}`}
                    strokeWidth={2.4}
                />
            </div>
        </div>
    )
}

const ServerRow = memo(function ServerRow({ server, stats }: { server: ServerRecord; stats?: ServerStats }) {
    const navigate = useNavigate()
    const stopServer = useServerStore(state => state.stopServer)
    const online = server.status === "Online"
    const busy = server.status === "Starting" || server.status === "Stopping"

    const players = online
        ? stats
            ? { current: stats.playerCount, max: stats.maxPlayers }
            : parsePlayers(server.players)
        : { current: 0, max: 0 }

    const processMemory = online ? (stats?.processMemoryMB ?? null) : null
    const heapMemory = online ? (stats?.memoryUsedMB ?? null) : null
    const memUsed = processMemory ?? heapMemory
    const memMax = stats?.memoryMaxMB ?? server.ramMB
    const memPercent = heapMemory !== null && memMax > 0 ? Math.min(100, (heapMemory / memMax) * 100) : 0
    const tps = online ? (stats?.tps ?? null) : null

    const handleToggle = (event: React.MouseEvent) => {
        event.stopPropagation()
        if (busy) return
        if (online) {
            stopServer(server.id)
        } else {
            navigate(`/servers/${server.id}?start=true`)
        }
    }

    return (
        <div
            role="button"
            tabIndex={0}
            onClick={() => navigate(`/servers/${server.id}`)}
            onKeyDown={(e) => {
                if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return
                e.preventDefault()
                navigate(`/servers/${server.id}`)
            }}
            className="group grid cursor-pointer grid-cols-[minmax(0,1.5fr)_minmax(62px,0.7fr)_minmax(52px,0.6fr)_minmax(90px,1.1fr)_minmax(32px,0.4fr)_32px] items-center gap-2 border-t border-border px-4 py-4 text-left lg:gap-3 lg:px-6 transition-colors duration-200 hover:bg-muted/40 focus-visible:outline-none focus-visible:bg-muted/40"
        >
            <div className="flex min-w-0 items-center gap-3">
                <span className={`status-dot ${
                    online
                        ? "status-dot-online"
                        : server.status === "Starting"
                          ? "status-dot-starting"
                          : server.status === "Stopping"
                            ? "status-dot-stopping"
                            : "status-dot-offline"
                }`} />
                <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[13.5px] font-medium text-foreground"><span className="truncate">{server.name}</span>{server.proxyLink && <Link2 className="h-3.5 w-3.5 text-primary shrink-0" aria-label="Linked to Velocity" />}</div>
                    <div className="mt-0.5 truncate text-[12px] text-muted-foreground">
                        {server.framework} {server.version}
                    </div>
                </div>
            </div>

            <div className={`text-[12.5px] font-medium ${
                online
                    ? "text-primary"
                    : server.status === "Starting"
                      ? "text-yellow-300"
                      : server.status === "Stopping"
                        ? "text-orange-300"
                        : "text-muted-foreground"
            }`}>
                {server.status === "Idle" ? "Offline" : server.status}
            </div>

            <div className="font-data text-[12.5px] text-foreground">
                {online && server.framework === "Velocity" ? (stats?.playersKnown ? stats.playerCount : "—") : online ? `${players.current}${players.max ? ` / ${players.max}` : ""}` : "—"}
            </div>

            <div>
                {memUsed !== null ? (
                    <>
                        <div className="font-data text-[12px] text-foreground">
                            {formatRam(Math.round(memUsed))} {processMemory != null ? "RSS" : "/ " + formatRam(memMax)}
                        </div>
                        {heapMemory != null && <div className="mt-1.5 h-1 w-full max-w-[110px] overflow-hidden rounded-full bg-muted">
                            <div
                                className="h-full w-full origin-left rounded-full bg-primary transition-transform duration-300 ease-out"
                                style={{ transform: `scaleX(${Math.max(0, Math.min(memPercent, 100)) / 100})` }}
                            />
                        </div>}
                    </>
                ) : (
                    <span className="font-data text-[12px] text-muted-foreground">{formatRam(server.ramMB)} alloc</span>
                )}
            </div>

            <div className="font-data text-[12.5px]">
                {tps !== null ? (
                    <span className={tps >= 18 ? "text-primary" : tps >= 14 ? "text-[hsl(var(--chart-3))]" : "text-destructive"}>
                        {tps.toFixed(1)}
                    </span>
                ) : (
                    <span className="text-muted-foreground">—</span>
                )}
            </div>

            <button
                type="button"
                onClick={handleToggle}
                aria-label={online ? `Stop ${server.name}` : `Start ${server.name}`}
                disabled={busy}
                className={`grid h-8 w-8 place-items-center rounded-full border transition-colors duration-150 ${
                    online
                        ? "border-border text-muted-foreground hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive"
                        : busy
                          ? "cursor-default border-border text-muted-foreground opacity-60"
                          : "border-border text-muted-foreground hover:border-primary/40 hover:bg-primary/10 hover:text-primary"
                }`}
            >
                {busy ? <Spinner className="h-3.5 w-3.5" /> : online ? <Square className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            </button>
        </div>
    )
})

function formatServerEventStatus(status: ServerRecord["status"]) {
    if (status === "Starting") return "starting"
    if (status === "Online") return "started"
    if (status === "Stopping") return "stopping"
    return "stopped"
}

function ActivityFeed({ events }: { events: ServerEvent[] }) {
    if (events.length === 0) {
        return (
            <div className="flex flex-col items-center gap-2 py-7 text-center">
                <Activity className="h-5 w-5 text-muted-foreground/50" />
                <p className="text-[12.5px] text-muted-foreground">
                    No activity yet this session.
                    <br />
                    Server starts and stops will show up here.
                </p>
            </div>
        )
    }

    return (
        <div className="space-y-0.5">
            {events.slice(0, 5).map((event) => (
                <div
                    key={`${event.serverId}-${event.at}`}
                    className="flex items-center gap-2.5 rounded-xl px-2 py-2"
                >
                    <span className={`status-dot ${
                        event.status === "Online"
                            ? "status-dot-online"
                            : event.status === "Starting"
                              ? "status-dot-starting"
                              : event.status === "Stopping"
                                ? "status-dot-stopping"
                                : "status-dot-offline"
                    }`} />
                    <span className="min-w-0 flex-1 truncate text-[13px] text-foreground">
                        <span className="font-medium">{event.serverName}</span>{" "}
                        <span className="text-muted-foreground">{formatServerEventStatus(event.status)}</span>
                    </span>
                    <span className="font-data shrink-0 text-[11.5px] text-muted-foreground">{timeAgo(event.at)}</span>
                </div>
            ))}
        </div>
    )
}

export function DashboardPage() {
    const navigate = useNavigate()
    const { servers, loaded, stats, events } = useServerStore()

    const runningServers = useMemo(() => servers.filter(server => server.status === "Online"), [servers])

    const totalPlayers = useMemo(
        () =>
            runningServers.reduce((sum, server) => {
                if (server.framework === "Velocity") return sum // Avoid counting the same players again through the proxy.
                const liveStats = stats[server.id]
                if (liveStats) return sum + liveStats.playerCount
                return sum + parsePlayers(server.players).current
            }, 0),
        [runningServers, stats]
    )

    const memTotals = runningServers.reduce(
        (acc, server) => {
            const liveStats = stats[server.id]
            const rss = liveStats?.processMemoryMB
            if (rss != null) { acc.used += rss; acc.measured++ }
            const heap = liveStats?.memoryUsedMB
            if (heap != null) { acc.heap += heap; acc.max += liveStats?.memoryMaxMB ?? server.ramMB; acc.heapMeasured++ }
            return acc
        },
        { used: 0, max: 0, measured: 0, heap: 0, heapMeasured: 0 }
    )
    const hasHeap = runningServers.length > 0 && memTotals.heapMeasured === runningServers.length && memTotals.max > 0
    const memPercent = hasHeap ? (memTotals.heap / memTotals.max) * 100 : 0

    const tpsValues = runningServers
        .map((server) => stats[server.id]?.tps)
        .filter((tps): tps is number => tps != null)
    const avgTps = tpsValues.length > 0 ? tpsValues.reduce((a, b) => a + b, 0) / tpsValues.length : null

    if (!loaded) {
        return (
            <div className="flex min-h-[calc(100vh-60px)] flex-1 items-center justify-center">
                <Spinner className="h-5 w-5 text-muted-foreground" />
            </div>
        )
    }

    if (servers.length === 0) {
        return (
            <div
                className="mx-auto grid min-h-[calc(100vh-60px)] w-full max-w-[980px] items-center gap-8 px-8 pb-12 lg:grid-cols-[1.05fr_0.95fr]"
            >
                <div>
                    <div className="grid h-16 w-16 place-items-center rounded-2xl border border-primary/15 bg-gradient-to-br from-primary/15 to-card shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]">
                        <img src={catalystIcon} alt="Catalyst" className="h-10 w-10 object-contain" />
                    </div>
                    <p className="mt-7 text-[11px] font-semibold uppercase tracking-[0.16em] text-primary">Your server workspace</p>
                    <h1 className="mt-2 max-w-md text-[34px] font-semibold leading-[1.08] tracking-[-0.035em] text-foreground">Launch your first world with a clear setup.</h1>
                    <p className="mt-4 max-w-md text-[14px] leading-7 text-muted-foreground">Catalyst prepares the runtime, memory and analytics. You stay in control of every setting.</p>
                    <div className="mt-7 flex flex-wrap gap-3">
                        <Button onClick={() => navigate("/servers?create=true")}><Plus className="h-4 w-4" />Create server</Button>
                        <Button variant="outline" onClick={() => navigate("/servers")}><Server className="h-4 w-4" />Import existing</Button>
                    </div>
                </div>
                <div className="rounded-3xl border border-border bg-card p-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.05),0_18px_50px_rgba(0,0,0,0.10)]">
                    <div className="px-3 pb-3 pt-2">
                        <p className="text-[12px] font-semibold text-foreground">Getting started</p>
                        <p className="mt-1 text-[11.5px] text-muted-foreground">Three steps from empty workspace to online server.</p>
                    </div>
                    {[
                        { icon: Server, step: "01", title: "Choose your runtime", detail: "Vanilla, Fabric, Cardboard, Paper, Purpur or Velocity" },
                        { icon: Square, step: "02", title: "Review resources", detail: "Set memory and optional analytics" },
                        { icon: Play, step: "03", title: "Start and monitor", detail: "Console, players and health in one place" },
                    ].map(item => (
                        <div key={item.step} className="flex items-center gap-3 border-t border-border px-3 py-4">
                            <div className="grid h-9 w-9 place-items-center rounded-xl border border-primary/15 bg-primary/10 text-primary"><item.icon className="h-4 w-4" /></div>
                            <div className="min-w-0 flex-1"><p className="text-[12.5px] font-medium text-foreground">{item.title}</p><p className="mt-0.5 text-[11px] text-muted-foreground">{item.detail}</p></div>
                            <span className="font-data text-[10.5px] text-muted-foreground">{item.step}</span>
                        </div>
                    ))}
                </div>
            </div>
        )
    }

    return (
        <div
            className="mx-auto w-full max-w-[1240px] px-8 pb-10 pt-8"
        >
            {/* Hero row — greeting left, big live numbers right */}
            <div
                className="flex flex-wrap items-end justify-between gap-x-10 gap-y-6"
            >
                <div>
                    <h1 className="text-[34px] font-medium leading-none tracking-tight text-foreground">Dashboard</h1>
                    <p className="mt-2.5 text-[14px] text-muted-foreground">
                        {runningServers.length > 0
                            ? `${runningServers.length} of ${servers.length} servers running — all systems good.`
                            : "All servers are stopped. Start one to get going."}
                    </p>
                </div>

                <div className="flex flex-wrap items-end gap-x-10 gap-y-4">
                    <div>
                        <HeroStat label="Servers" value={servers.length} />
                    </div>
                    <div>
                        <HeroStat label="Running" value={runningServers.length} active={runningServers.length > 0} />
                    </div>
                    <div>
                        <HeroStat label="Game server players" value={totalPlayers} active={totalPlayers > 0} />
                    </div>
                    <div>
                        <HeroStat
                            label={memTotals.measured < runningServers.length ? "Process RAM (partial)" : "Process RAM"}
                            value={memTotals.used}
                            format={(v) => runningServers.length > 0 && memTotals.measured === 0 ? "—" : formatRam(Math.round(v))}
                            active={memTotals.used > 0}
                        />
                    </div>
                </div>
            </div>

            {/* Bento grid */}
            <div
                className="mt-8 grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(300px,1fr)]"
            >
                {/* Servers — wide card */}
                <section
                    className="overflow-hidden rounded-2xl border border-border bg-card shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]"
                >
                    <div className="flex items-center justify-between px-6 pb-2 pt-6">
                        <h2 className="text-[16px] font-medium text-foreground">Servers</h2>
                        <button
                            type="button"
                            onClick={() => navigate("/servers")}
                            className="inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-[12.5px] font-medium text-muted-foreground transition-colors duration-200 hover:bg-muted hover:text-foreground"
                        >
                            View all
                            <ChevronRight className="h-3.5 w-3.5" />
                        </button>
                    </div>
                    <div className="grid grid-cols-[minmax(0,1.5fr)_minmax(62px,0.7fr)_minmax(52px,0.6fr)_minmax(90px,1.1fr)_minmax(32px,0.4fr)_32px] gap-2 px-4 pb-3 pt-2 lg:gap-3 lg:px-6 text-[11.5px] text-muted-foreground">
                        <span>Server</span>
                        <span>Status</span>
                        <span>Players</span>
                        <span>Memory</span>
                        <span>TPS</span>
                        <span />
                    </div>
                    <div>
                        {servers.slice(0, 6).map((server) => (
                            <ServerRow key={server.id} server={server} stats={stats[server.id]} />
                        ))}
                    </div>
                </section>

                {/* Right column */}
                <div className="flex flex-col gap-5">
                    {/* Live performance gauge */}
                    <section
                        className="rounded-2xl border border-border bg-card px-6 pb-5 pt-6 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]"
                    >
                        <h2 className="text-[16px] font-medium text-foreground">Live performance</h2>
                        <div className="mt-1 flex justify-center">
                            <RadialGauge
                                key={runningServers.length > 0 ? "live" : "idle"}
                                value={memPercent}
                                label={hasHeap ? "JVM heap in use" : runningServers.length > 0 ? "Process RAM" : "No servers running"}
                                display={hasHeap ? undefined : memTotals.measured ? formatRam(memTotals.used) : "—"}
                                size={190}
                            />
                        </div>
                        <div className="mt-1 flex items-center justify-between rounded-xl bg-muted/50 px-4 py-3">
                            <span className="text-[12.5px] text-muted-foreground">Avg. TPS</span>
                            <span className={`font-data text-[14px] font-medium ${avgTps != null && avgTps >= 18 ? "text-primary" : avgTps != null ? "text-[hsl(var(--chart-3))]" : "text-muted-foreground"}`}>
                                {avgTps != null ? avgTps.toFixed(1) : "—"}
                            </span>
                        </div>
                    </section>

                    {/* Action pair — one lime, one violet */}
                    <div className="grid grid-cols-2 gap-4">
                        <button
                            type="button"
                            onClick={() => navigate("/servers?create=true")}
                            className="group flex h-[120px] flex-col justify-between rounded-2xl bg-primary p-4 text-left text-primary-foreground active:scale-[0.99]"
                        >
                            <span className="grid h-8 w-8 place-items-center rounded-full bg-black/10">
                                <Plus className="h-4 w-4" />
                            </span>
                            <span className="text-[14px] font-medium leading-tight">
                                New
                                <br />
                                server
                            </span>
                        </button>
                        <button
                            type="button"
                            onClick={() => navigate("/analytics")}
                            className="group flex h-[120px] flex-col justify-between rounded-2xl bg-[hsl(var(--chart-2))] p-4 text-left text-white active:scale-[0.99]"
                        >
                            <span className="grid h-8 w-8 place-items-center rounded-full bg-white/15">
                                <Activity className="h-4 w-4" />
                            </span>
                            <span className="text-[14px] font-medium leading-tight">
                                Player
                                <br />
                                analytics
                            </span>
                        </button>
                    </div>

                    {/* Activity */}
                    <section
                        className="rounded-2xl border border-border bg-card px-5 py-5 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]"
                    >
                        <h2 className="px-1 text-[16px] font-medium text-foreground">Activity</h2>
                        <div className="mt-2">
                            <ActivityFeed events={events} />
                        </div>
                    </section>
                </div>
            </div>
        </div>
    )
}
