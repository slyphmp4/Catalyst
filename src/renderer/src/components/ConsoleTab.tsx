import { useState, useEffect, useLayoutEffect, useRef, memo } from "react"
import { FixedSizeList as List, type ListOnScrollProps } from "react-window"
import { Input } from "@/components/ui/input"
import { ArrowDown, Send } from "lucide-react"
import { CONSOLE_WINDOW_LINES } from "@shared/console"
import type { ConsoleLine } from "@shared/types"

// ═══════════════════════════════════════════════════════════
// ANSI text parser — extracted so it can be used in memoized rows
// ═══════════════════════════════════════════════════════════
function renderAnsiText(text: string) {
    if (!text.includes("\x1b[")) return text
    const segments: React.ReactNode[] = []
    const regex = /\x1b\[([0-9;]*)m/g
    let lastIndex = 0
    let color: string | null = null
    let match: RegExpExecArray | null
    let keyIndex = 0

    while ((match = regex.exec(text)) !== null) {
        const chunk = text.slice(lastIndex, match.index)
        if (chunk) {
            segments.push(
                <span key={`ansi-${keyIndex++}`} style={{ color: color ?? undefined }}>
                    {chunk}
                </span>
            )
        }

        const params = match[1]
            .split(";")
            .map((value) => parseInt(value, 10))
            .filter((value) => !Number.isNaN(value))

        if (params.length === 0 || params.includes(0) || params.includes(39)) {
            color = null
        } else {
            const colorIndex = params.indexOf(38)
            if (colorIndex !== -1 && params[colorIndex + 1] === 2) {
                const r = params[colorIndex + 2]
                const g = params[colorIndex + 3]
                const b = params[colorIndex + 4]
                if ([r, g, b].every((value) => typeof value === "number" && !Number.isNaN(value))) {
                    color = `rgb(${r}, ${g}, ${b})`
                }
            }
        }

        lastIndex = regex.lastIndex
    }

    const tail = text.slice(lastIndex)
    if (tail) {
        segments.push(
            <span key={`ansi-${keyIndex++}`} style={{ color: color ?? undefined }}>
                {tail}
            </span>
        )
    }

    return segments
}

// ═══════════════════════════════════════════════════════════
// Memoized console line row — prevents re-renders of unchanged lines
// ═══════════════════════════════════════════════════════════
const ConsoleLineRow = memo(function ConsoleLineRow({
    line,
}: {
    line: ConsoleLine
}) {
    return (
        <div
            className={
                line.type === "stderr"
                    ? "whitespace-pre text-[hsl(0_62%_62%)]"
                    : line.type === "system"
                      ? "whitespace-pre text-[hsl(152_55%_55%)]"
                      : "whitespace-pre text-[hsl(220_12%_88%)]"
            }
        >
            {renderAnsiText(line.text)}
        </div>
    )
})

// ═══════════════════════════════════════════════════════════
// Virtualized row renderer for react-window
// ═══════════════════════════════════════════════════════════
function RowRenderer({
    index,
    style,
    data,
}: {
    index: number
    style: React.CSSProperties
    data: Row[]
}) {
    return (
        <div style={style}>
            <ConsoleLineRow line={data[index]} />
        </div>
    )
}

interface ConsoleTabProps {
    serverId: string
    isOnline: boolean
}

type Row = ConsoleLine & { key: number }
const CONSOLE_LINE_HEIGHT = 20
const VIEW_HEIGHT = 388
let readerSequence = 0

function rowKey(index: number, rows: Row[]) {
    return rows[index].key
}

export const ConsoleTab = memo(function ConsoleTab(props: ConsoleTabProps) {
    // Drop the input, cursor and pending responses together on a server switch.
    return <ConsoleSession key={props.serverId} {...props} />
})

function ConsoleSession({ serverId, isOnline }: ConsoleTabProps) {
    const [lines, setLines] = useState<Row[]>([])
    const [commandInput, setCommandInput] = useState("")
    const [commandError, setCommandError] = useState("")
    const [sending, setSending] = useState(false)
    const [paused, setPaused] = useState(false)
    const [readError, setReadError] = useState(false)
    const listRef = useRef<List<Row[]>>(null)
    const cursor = useRef<number | undefined>(undefined)
    const nextKey = useRef(0)

    function append(batch: ConsoleLine[]) {
        if (!batch.length) return
        const rows = batch.map(line => ({ ...line, key: ++nextKey.current }))
        setLines(previous => previous.concat(rows).slice(-CONSOLE_WINDOW_LINES))
    }

    useEffect(() => {
        if (!serverId || paused || readError) return
        const reader = ++readerSequence
        let active = true
        async function follow() {
            try {
                while (active) {
                    const batch = await window.context.readConsole(serverId, reader, cursor.current)
                    if (!active || !batch) return
                    cursor.current = batch.cursor
                    append(batch.lines)
                }
            } catch {
                if (active) setReadError(true)
            }
        }
        void follow()
        return () => {
            active = false
            void window.context.releaseConsole(reader).catch(() => undefined)
        }
    }, [serverId, paused, readError])

    useLayoutEffect(() => {
        if (!paused && lines.length) listRef.current?.scrollToItem(lines.length - 1, "end")
    }, [lines, paused])

    const bottom = Math.max(0, lines.length * CONSOLE_LINE_HEIGHT - VIEW_HEIGHT)
    function handleScroll({ scrollOffset, scrollUpdateWasRequested }: ListOnScrollProps) {
        if (!scrollUpdateWasRequested) setPaused(scrollOffset < bottom - 2)
    }

    async function handleSendCommand() {
        const command = commandInput.trim()
        if (!serverId || !isOnline || !command || sending) return
        setSending(true)
        setCommandError("")
        try {
            const result = await window.context.sendCommand(serverId, command)
            if (!result.success) {
                setCommandError(result.error || "Command not sent. Try again.")
                return
            }
            append([{ timestamp: new Date().toISOString(), text: "> " + command, type: "system" }])
            setPaused(false)
            setCommandInput(current => current === commandInput ? "" : current)
        } catch {
            setCommandError("Could not confirm command delivery. Check the console before retrying.")
        } finally {
            setSending(false)
        }
    }

    return (
        <div>
            <div className="flex items-center gap-2 mb-3">
                <h2 className="text-lg font-semibold">Console</h2>
                <span className={`h-2 w-2 rounded-full ${isOnline ? "bg-primary animate-pulse" : "bg-muted-foreground/40"}`} />
                {paused && (
                    <button type="button" className="ml-auto inline-flex items-center gap-1 text-xs text-primary hover:underline"
                        onClick={() => setPaused(false)}>
                        <ArrowDown className="h-3.5 w-3.5" /> Jump to latest
                    </button>
                )}
            </div>
            <div className="rounded-xl border border-border overflow-hidden">
                {readError && (
                    <div role="alert" className="flex items-center gap-3 px-4 py-2 text-xs text-destructive">
                        Console connection lost.
                        <button type="button" className="underline" onClick={() => setReadError(false)}>Retry</button>
                    </div>
                )}
                <div className="console-surface h-[420px] overflow-x-auto font-mono text-xs select-text p-4">
                    {lines.length === 0 ? (
                        <p className="text-muted-foreground">
                            {isOnline ? "Waiting for output..." : "Start the server to see console output"}
                        </p>
                    ) : (
                        <List<Row[]>
                            ref={listRef}
                            height={VIEW_HEIGHT}
                            itemCount={lines.length}
                            itemSize={CONSOLE_LINE_HEIGHT}
                            width="100%"
                            itemData={lines}
                            itemKey={rowKey}
                            initialScrollOffset={bottom}
                            onScroll={handleScroll}
                            overscanCount={6}
                        >
                            {RowRenderer}
                        </List>
                    )}
                </div>
                <form className="flex items-center gap-2 px-4 py-3 border-t border-border bg-card/50"
                    onSubmit={event => { event.preventDefault(); void handleSendCommand() }}>
                    <Input
                        data-console-input="true"
                        aria-label="Server command"
                        value={commandInput}
                        onChange={event => setCommandInput(event.target.value)}
                        placeholder={isOnline ? "Send a command" : "Server is offline"}
                        disabled={!isOnline}
                        className="font-mono text-xs border-0 bg-transparent shadow-none focus-visible:ring-0 px-0 h-8"
                    />
                    <button type="submit" aria-label="Send command" disabled={!isOnline || !commandInput.trim() || sending}
                        className="rounded-md p-2 text-primary transition-colors hover:bg-primary/10 disabled:text-muted-foreground disabled:opacity-50">
                        <Send className="h-3.5 w-3.5" />
                    </button>
                </form>
                {commandError && <p role="alert" className="px-4 pb-3 text-xs text-destructive">{commandError}</p>}
            </div>
        </div>
    )
}
