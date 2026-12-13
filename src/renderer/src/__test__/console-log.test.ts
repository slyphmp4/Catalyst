// @vitest-environment node
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { ConsoleLog, createLogDecoder } from "../../../main/lib/console-log"

let log: ConsoleLog
const append = (id: string, text: string) => log.append(id, { timestamp: "same", text, type: "stdout" })

beforeEach(() => {
  vi.useFakeTimers()
  log = new ConsoleLog()
})
afterEach(() => { vi.useRealTimers() })

test("one read resolves once per burst, even when output races the initial snapshot", async () => {
  append("a", "initial")
  const snapshot = log.read(1, "a", 1)
  append("a", "repeated")
  const cursor = (await snapshot)!.cursor
  const read = log.read(1, "a", 1, cursor)
  append("a", "repeated")
  for (let n = 0; n < 10000; n++) append("other", String(n))
  expect(vi.getTimerCount()).toBe(1)
  await vi.advanceTimersByTimeAsync(40)
  const result = await read
  expect(result?.lines.map(line => line.text)).toEqual(["repeated", "repeated"])
  expect(result?.cursor).toBe(3)
  for (let n = 0; n < 10000; n++) append("a", String(n))
  expect(vi.getTimerCount()).toBe(0)
  const buffered = log.read(1, "a", 1, result!.cursor)
  await vi.advanceTimersByTimeAsync(40)
  const latest = await buffered
  expect(latest?.lines).toHaveLength(300)
  expect(latest?.lines[0].text).toBe("9700")
  expect(latest?.lines.at(-1)?.text).toBe("9999")
  expect(log.history("a")).toHaveLength(500)
  expect(log.history("a")[0].text).toBe("9500")
})

test("releasing an old tab never cancels the new one and deleted servers free their history", async () => {
  const old = log.read(1, "old", 1, 0)
  append("old", "late")
  const current = log.read(1, "new", 2, 0)
  const otherWindow = log.read(2, "old", 1, 0)
  log.release(1, 1)
  append("new", "right server")
  log.clear("old")
  await expect(old).resolves.toBeNull()
  await expect(otherWindow).resolves.toBeNull()
  expect(log.history("old")).toEqual([])
  await vi.advanceTimersByTimeAsync(40)
  await expect(current).resolves.toMatchObject({ cursor: 1, lines: [{ text: "right server" }] })
  const waiting = log.read(1, "new", 2, 1)
  expect(vi.getTimerCount()).toBe(0)
  log.release(1)
  await expect(waiting).resolves.toBeNull()
})

test("history stays within a character budget and releases evicted rows", () => {
  for (let i = 0; i < 700; i++) append("a", "x".repeat(9000))
  const rows = log.history("a")
  expect(rows).toHaveLength(64)
  expect(rows[0].text).toHaveLength(8192)
  expect(rows[0].text.endsWith("[truncated]")).toBe(true)
  for (let i = 0; i < 500; i++) append("a", String(i))
  expect(log.history("a").map(row => row.text)).toEqual(Array.from({ length: 500 }, (_, i) => String(i)))
})

test("UTF-8 across chunks, CRLF, missing final newline and oversized lines", () => {
  const output: [string, boolean][] = []
  const decoder = createLogDecoder((text, truncated) => output.push([text, truncated]))
  for (const byte of Buffer.from("Игрок 🚀\r\n\n")) decoder.write(Buffer.from([byte]))
  decoder.write(Buffer.from("a".repeat(8192) + "\r"))
  decoder.write(Buffer.from("\n" + "b".repeat(2 ** 20) + "\r\nend"))
  decoder.end()
  expect(output).toEqual([
    ["Игрок 🚀", false], ["a".repeat(8192), false],
    [expect.stringMatching(/… \[truncated\]$/), true], ["end", false],
  ])
  expect(output[2][0].length).toBeLessThanOrEqual(8192)
})
