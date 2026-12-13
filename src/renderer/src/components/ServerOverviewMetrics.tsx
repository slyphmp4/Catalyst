import { memo } from "react"
import { DitherMetricTile } from "@/components/DitherMetricTile"
import { formatRam } from "@/utils/format-ram"
import { formatBytes } from "@/utils/format-bytes"
import { useServerStore } from "@/stores/serverStore"
import type { ServerRuntimeStatus } from "@shared/types"

interface MetricProps {
    serverId: string
    framework: string
    ramMB: number
    currentStatus: ServerRuntimeStatus
    diskUsage: number | null
    diskUsageLoading: boolean
}

function isValue(value: number | null): value is number {
    return value !== null
}

export const ServerOverviewMetrics = memo(function ServerOverviewMetrics({
    serverId, framework, ramMB, currentStatus, diskUsage, diskUsageLoading,
}: MetricProps) {
    const isOnline = currentStatus === "Online"
    const liveStats = useServerStore(state => isOnline ? state.stats[serverId] : undefined)
    const overviewHistory = useServerStore(state => state.history[serverId]) ?? []
    const memoryMax = liveStats?.memoryMaxMB ?? ramMB
    const processMemory = liveStats?.processMemoryMB
    const memoryUsed = processMemory ?? liveStats?.memoryUsedMB
    return (
        <div className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-4">
            <DitherMetricTile
                label="Players now"
                value={isOnline && (framework !== "Velocity" || liveStats?.playersKnown) ? (liveStats?.playerCount ?? 0) : "-"}
                suffix={isOnline && framework !== "Velocity" ? "/ " + (liveStats?.maxPlayers ?? 20) : undefined}
                detail={isOnline ? framework === "Velocity" ? liveStats?.playersKnown ? "Players connected to proxy" : "Waiting for proxy player count" : "Live player count" : "Server offline"}
                data={framework === "Velocity" && !liveStats?.playersKnown ? [] : overviewHistory.map(point => point.players).filter(isValue)}
                color="blue"
                trendIntent="higher"
            />
            <DitherMetricTile
                label="Memory usage"
                value={isOnline && memoryUsed != null ? formatRam(memoryUsed) : "-"}
                detail={isOnline && memoryUsed != null
                    ? (processMemory != null ? "Process RAM · " : "JVM heap · ") + formatRam(memoryMax) + " heap limit"
                    : isOnline ? "Waiting for memory sample" : formatRam(ramMB) + " heap limit"}
                data={overviewHistory.map(point => point.memory).filter(isValue)}
                trendFormatter={formatRam}
                color="purple"
                trendIntent="lower"
            />
            <DitherMetricTile
                label={framework === "Velocity" ? "Proxy runtime" : "Tick rate"}
                value={framework === "Velocity" ? currentStatus : isOnline && liveStats?.tps != null ? liveStats.tps.toFixed(1) : "-"}
                suffix={framework === "Velocity" ? undefined : liveStats?.tpsSource === "estimated" ? "est. TPS" : "TPS"}
                detail={framework === "Velocity" ? "No Minecraft tick loop" : liveStats?.tpsSource === "estimated" ? "Estimated from tick duration" : isOnline && liveStats?.tps == null ? "Waiting for server tick data" : "20.0 is ideal"}
                data={overviewHistory.map(point => point.tps).filter(isValue)}
                color="green"
                precision={1}
                trendIntent="higher"
            />
            <DitherMetricTile
                label="Storage"
                value={diskUsage !== null ? formatBytes(diskUsage) : diskUsageLoading ? "..." : "-"}
                detail="Server files on disk"
                data={[]}
                trendFormatter={formatBytes}
                trendThreshold={1024}
                showChart={false}
                trendIntent="neutral"
            />
        </div>
    )
})
