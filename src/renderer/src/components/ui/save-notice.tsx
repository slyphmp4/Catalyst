import { useEffect, useState } from "react"
import { createPortal } from "react-dom"
import { CheckCircle2, X } from "lucide-react"

export type SaveMessage = {
    title: string
    description: string
    dismissLabel: string
}

type SaveNoticeProps = {
    message: SaveMessage
    onDismiss: () => void
}

export function SaveNotice({ message, onDismiss }: SaveNoticeProps) {
    const [hovered, setHovered] = useState(false)
    const [focused, setFocused] = useState(false)

    useEffect(() => {
        if (hovered || focused) return
        const timer = window.setTimeout(onDismiss, 4500)
        return () => window.clearTimeout(timer)
    }, [message, onDismiss, hovered, focused])

    return createPortal(
        <div
            role="status"
            aria-atomic="true"
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            className="save-notice fixed bottom-6 right-6 z-[10000] grid max-h-[calc(100dvh_-_3rem)] w-[384px] max-w-[calc(100vw_-_3rem)] grid-cols-[2rem_minmax(0,1fr)_2rem] items-start gap-3 overflow-y-auto rounded-2xl border border-border bg-popover p-4 text-foreground shadow-[0_8px_32px_rgba(0,0,0,0.22)]"
        >
            <div className="grid h-8 w-8 place-items-center rounded-full bg-primary/10 text-primary">
                <CheckCircle2 className="h-[18px] w-[18px]" aria-hidden="true" />
            </div>
            <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
                <p className="text-sm font-semibold leading-5">{message.title}</p>
                <p className="text-pretty text-[13px] leading-5 text-muted-foreground">{message.description}</p>
            </div>
            <button
                type="button"
                aria-label={message.dismissLabel}
                onClick={onDismiss}
                className="grid h-8 w-8 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
                <X className="h-4 w-4" aria-hidden="true" />
            </button>
        </div>,
        document.body
    )
}
