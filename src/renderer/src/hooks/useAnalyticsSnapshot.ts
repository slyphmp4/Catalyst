import { useEffect, useReducer, useState } from "react"
import type { AnalyticsSnapshot } from "@shared/types"

const POLL_INTERVAL = 30_000

function pollWhileVisible(read: () => Promise<void>) {
    let timer: number | undefined
    const sync = () => {
        window.clearInterval(timer)
        if (!document.hidden) {
            void read()
            timer = window.setInterval(read, POLL_INTERVAL)
        }
    }
    document.addEventListener("visibilitychange", sync)
    sync()
    return () => {
        document.removeEventListener("visibilitychange", sync)
        window.clearInterval(timer)
    }
}

// The parent keys the tab by server. Each mounted tab owns one revision and one poll.
export function useAnalyticsSnapshot(serverId: string) {
    const [data, setData] = useState<AnalyticsSnapshot | null>(null)
    const [issue, setIssue] = useState<string | null>(null)
    const [fresh, setFresh] = useState(false)
    const [attempt, retry] = useReducer(value => value + 1, 0)

    useEffect(() => {
        let cancelled = false
        let reading = false
        let revision: string | undefined
        let lastSignal = 0

        const read = async () => {
            if (document.hidden || cancelled || reading) return
            reading = true
            try {
                const result = await window.context.getAnalyticsSnapshot(serverId, revision)
                if (cancelled) return
                if (result.success) {
                    if (!result.unchanged) {
                        revision = result.revision
                        lastSignal = Date.parse(result.data.lastUpdated)
                        setData(result.data)
                    }
                    setIssue(null)
                    setFresh(Math.abs(Date.now() - lastSignal) <= POLL_INTERVAL * 3)
                } else {
                    if (result.error === "unsupported-platform" || result.error === "analytics-disabled" ||
                        result.error === "Server not found") {
                        revision = undefined
                        setData(null)
                    }
                    setIssue(result.error)
                    setFresh(false)
                }
            } catch {
                if (!cancelled) {
                    setIssue("read-error")
                    setFresh(false)
                }
            } finally {
                reading = false
            }
        }

        const stopPolling = pollWhileVisible(read)
        return () => {
            cancelled = true
            stopPolling()
        }
    }, [serverId, attempt])

    return { data, issue, fresh, retry }
}
