import { StringDecoder } from "node:string_decoder"
import { CONSOLE_WINDOW_LINES, type ConsoleBatch } from "@shared/console"
import type { ConsoleLine } from "@shared/types"

const MAX_HISTORY = 500
const MAX_HISTORY_CHARS = 512 * 1024
const MAX_LINE = 8192
const BATCH_MS = 40
const TRUNCATED = " … [truncated]"

function clip(text: string) {
  if (text.length <= MAX_LINE) return text
  let end = MAX_LINE - TRUNCATED.length
  if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--
  return text.slice(0, end) + TRUNCATED
}

// Bound partial lines too. A plugin may write megabytes without a newline.
// Keep stdout and stderr independent so split UTF-8 characters survive.
export function createLogDecoder(emit: (text: string, truncated: boolean) => void) {
  const decoder = new StringDecoder("utf8")
  let pending = ""
  const flush = () => {
    const line = pending.endsWith("\r") ? pending.slice(0, -1) : pending
    pending = ""
    if (line.trim()) emit(clip(line), line.length > MAX_LINE)
  }
  function consume(chunk: string) {
    let start = 0
    while (start < chunk.length) {
      const newline = chunk.indexOf("\n", start)
      const end = newline === -1 ? chunk.length : newline
      // Two extra characters distinguish a trailing CR from overflow.
      const room = MAX_LINE + 2 - pending.length
      if (room) pending += chunk.slice(start, Math.min(end, start + room))
      if (newline === -1) break
      flush()
      start = end + 1
    }
  }
  return {
    write(data: Buffer) { consume(decoder.write(data)) },
    end() { consume(decoder.end()); flush() },
  }
}

class History {
  private entries: (ConsoleLine | undefined)[] = []
  private chars = 0
  private count = 0
  cursor = 0

  append(line: ConsoleLine) {
    const text = clip(line.text)
    while (this.count === MAX_HISTORY || this.chars + text.length > MAX_HISTORY_CHARS) {
      const oldest = (this.cursor - this.count) % MAX_HISTORY
      this.chars -= this.entries[oldest]!.text.length
      this.entries[oldest] = undefined
      this.count--
    }
    this.entries[this.cursor % MAX_HISTORY] = text === line.text ? line : { ...line, text }
    this.chars += text.length
    this.count++
    this.cursor++
  }

  tail(limit: number, after = 0): ConsoleLine[] {
    const lines: ConsoleLine[] = []
    const start = Math.max(this.cursor - Math.min(limit, this.count), after)
    for (let i = start; i < this.cursor; i++) lines.push(this.entries[i % MAX_HISTORY]!)
    return lines
  }
}

interface Reader {
  serverId: string
  token: number
  after: number
  resolve: (value: ConsoleBatch | null) => void
  timer?: ReturnType<typeof setTimeout>
}

// Each window can have one outstanding read. The next request acknowledges
// the previous batch, so a busy renderer never accumulates an IPC backlog.
export class ConsoleLog {
  private histories = new Map<string, History>()
  private readers = new Map<number, Reader>()

  append(serverId: string, line: ConsoleLine) {
    let history = this.histories.get(serverId)
    if (!history) {
      history = new History()
      this.histories.set(serverId, history)
    }
    history.append(line)
    for (const [windowId, reader] of this.readers) {
      if (reader.serverId === serverId) this.schedule(windowId, reader)
    }
  }

  history(serverId: string) {
    return this.histories.get(serverId)?.tail(MAX_HISTORY) ?? []
  }

  private batch(id: string, after = 0): ConsoleBatch {
    const history = this.histories.get(id)
    return { cursor: history?.cursor ?? 0, lines: history?.tail(CONSOLE_WINDOW_LINES, after) ?? [] }
  }

  private schedule(windowId: number, reader: Reader) {
    if (reader.timer) return
    reader.timer = setTimeout(() => {
      this.readers.delete(windowId)
      reader.resolve(this.batch(reader.serverId, reader.after))
    }, BATCH_MS)
  }

  read(windowId: number, serverId: string, token: number, after?: number): Promise<ConsoleBatch | null> {
    this.release(windowId)
    const cursor = this.histories.get(serverId)?.cursor ?? 0
    if (after === undefined || after > cursor) return Promise.resolve(this.batch(serverId))
    return new Promise(resolve => {
      const reader = { serverId, token, after, resolve }
      this.readers.set(windowId, reader)
      // Lines might have arrived while the snapshot was on its way.
      if (cursor > after) this.schedule(windowId, reader)
    })
  }

  release(windowId: number, token?: number) {
    const reader = this.readers.get(windowId)
    if (!reader || (token !== undefined && token !== reader.token)) return
    this.readers.delete(windowId)
    clearTimeout(reader.timer)
    reader.resolve(null)
  }

  clear(serverId: string) {
    this.histories.delete(serverId)
    for (const [windowId, reader] of this.readers) {
      if (reader.serverId === serverId) this.release(windowId)
    }
  }
}

export const consoleLog = new ConsoleLog()
