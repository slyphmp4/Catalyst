import { lazy, Suspense, useCallback, useEffect, useState } from "react"
import { Minus, Square, X, Copy } from "@/components/icons"
import { AppSidebar } from "@/components/app-sidebar"
import { AnimatedOutlet } from "@/components/AnimatedOutlet"
import { startServerSync } from "@/stores/serverStore"
import { Bot } from "lucide-react"
import type { PublicAiAssistantSettings } from "@shared/types"

const dragRegion = { WebkitAppRegion: "drag" } as React.CSSProperties
const noDragRegion = { WebkitAppRegion: "no-drag" } as React.CSSProperties
const CommandPalette = lazy(() => import("@/components/CommandPalette").then((m) => ({ default: m.CommandPalette })))
const AiAssistantPanel = lazy(() => import("@/components/AiAssistantPanel").then((m) => ({ default: m.AiAssistantPanel })))
const AiAssistantOnboarding = lazy(() => import("@/components/AiAssistantOnboarding").then((m) => ({ default: m.AiAssistantOnboarding })))

export function DashboardLayout() {
    const [isMaximized, setIsMaximized] = useState(false)
    // null keeps the lazy bundle out of startup. false lets the dialog animate out.
    const [commandOpen, setCommandOpen] = useState<boolean | null>(null)
    const [assistantOpen, setAssistantOpen] = useState(false)
    const [assistantMounted, setAssistantMounted] = useState(false)
    const [onboarding, setOnboarding] = useState<PublicAiAssistantSettings | null>(null)
    const openAssistant = useCallback(() => {
        setAssistantMounted(true)
        setAssistantOpen(true)
    }, [])

    useEffect(() => {
        startServerSync()

        let disposed = false
        let receivedState = false
        const unsubscribe = window.context?.onWindowStateChanged?.((state) => {
            receivedState = true
            setIsMaximized(state.isMaximized)
        })
        window.context?.getWindowState?.().then((state) => {
            if (!disposed && !receivedState) setIsMaximized(state.isMaximized)
        }).catch(() => { /* Wait for the next window event. */ })

        window.context?.getAiAssistantSettings?.().then((settings) => {
            if (!disposed && !settings.onboardingCompleted) setOnboarding(settings)
        }).catch(error => console.error("Could not load assistant preferences", error))

        return () => {
            disposed = true
            unsubscribe?.()
        }
    }, [])

    useEffect(() => {
        const toggleCommands = (event: KeyboardEvent) => {
            if (event.repeat || event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey)) return
            // Match the physical key on non-Latin layouts, including Russian Ctrl+Л.
            if (event.code !== "KeyK" && event.key.toLowerCase() !== "k") return
            event.preventDefault()
            setCommandOpen(open => !open)
        }
        const openCommands = () => setCommandOpen(true)

        window.addEventListener("keydown", toggleCommands)
        window.addEventListener("catalyst:command-palette", openCommands)
        return () => {
            window.removeEventListener("keydown", toggleCommands)
            window.removeEventListener("catalyst:command-palette", openCommands)
        }
    }, [])

    useEffect(() => {
        window.addEventListener("catalyst:ai-assistant", openAssistant)
        return () => window.removeEventListener("catalyst:ai-assistant", openAssistant)
    }, [openAssistant])

    const handleControl = useCallback((action: "minimize" | "toggle-maximize" | "close") => {
        window.context?.windowControl?.(action)
    }, [])

    return (
        <div className="relative flex h-screen overflow-hidden bg-background text-foreground">
            <AppSidebar />

            <div className="flex h-screen min-w-0 flex-1 flex-col">
                <header
                    className="flex h-[60px] shrink-0 items-center justify-end border-b border-border pl-8 pr-4"
                    style={dragRegion}
                >
                    <div className="flex items-center gap-1" style={noDragRegion}>
                        <button
                            type="button"
                            className={`mr-2 inline-flex h-8 items-center gap-2 rounded-full border border-x-transparent border-b-transparent border-t-white/[0.075] bg-[#17191C] px-3 text-[12.5px] font-medium [font-synthesis:none] shadow-[0_1px_2px_rgba(0,0,0,0.16)] transition-[color,background-color,transform] duration-150 hover:bg-[#202329] hover:text-white active:scale-[0.97] ${
                                assistantOpen ? "text-white ring-1 ring-primary/35" : "text-[#BABABA]"
                            }`}
                            aria-label={assistantOpen ? "Close AI Assistant" : "Open AI Assistant"}
                            title={assistantOpen ? "Close AI Assistant" : "Open AI Assistant"}
                            onClick={assistantOpen ? () => setAssistantOpen(false) : openAssistant}
                        >
                            <Bot className="h-4 w-4" />
                            AI
                        </button>
                        <button
                            type="button"
                            className="grid h-8 w-9 place-items-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground"
                            aria-label="Minimize"
                            onClick={() => handleControl("minimize")}
                        >
                            <Minus className="h-3.5 w-3.5" />
                        </button>
                        <button
                            type="button"
                            className="grid h-8 w-9 place-items-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground"
                            aria-label={isMaximized ? "Restore" : "Maximize"}
                            onClick={() => handleControl("toggle-maximize")}
                        >
                            {isMaximized ? <Copy className="h-3.5 w-3.5" /> : <Square className="h-3.5 w-3.5" />}
                        </button>
                        <button
                            type="button"
                            className="grid h-8 w-9 place-items-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-destructive hover:text-destructive-foreground"
                            aria-label="Close"
                            onClick={() => handleControl("close")}
                        >
                            <X className="h-4 w-4" />
                        </button>
                    </div>
                </header>

                <main className="app-main-scroll relative min-h-0 flex-1 overflow-y-scroll">
                    <AnimatedOutlet />
                </main>
            </div>

            {commandOpen !== null && (
                <Suspense fallback={null}>
                    <CommandPalette open={commandOpen} onOpenChange={setCommandOpen} />
                </Suspense>
            )}

            <Suspense fallback={null}>
                {assistantMounted && <AiAssistantPanel open={assistantOpen} onOpenChange={setAssistantOpen} />}
                {onboarding && <AiAssistantOnboarding settings={onboarding} onOpenAssistant={openAssistant} />}
            </Suspense>
        </div>
    )
}
