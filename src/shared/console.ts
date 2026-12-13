import type { ConsoleLine } from "./types"

export const CONSOLE_WINDOW_LINES = 300

export interface ConsoleBatch {
  cursor: number
  lines: ConsoleLine[]
}

export type ReadConsole = (serverId: string, reader: number, after?: number) => Promise<ConsoleBatch | null>
export type ReleaseConsole = (reader: number) => Promise<void>
