export const VELOCITY_DEFAULT_HEAP_MB = 1024;

/** The proxy has its own release numbers, not Minecraft game versions. */
export function isVelocityVersion(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{1,3}\.\d{1,3}\.\d{1,3}(?:-SNAPSHOT)?$/.test(value)) return false;
  const [major, minor] = value.split(".").map(Number);
  return major >= 4 || (major === 3 && minor >= 4);
}

/** For small networks use 1 GiB. Additional planned capacity raises the heap.
 * The caller must enforce the host budget (heap + native memory + OS headroom).
 */
export function recommendVelocityHeapMB(expectedPlayers = 0): number {
  if (!Number.isSafeInteger(expectedPlayers) || expectedPlayers < 0 || expectedPlayers > 10000) throw new Error("Invalid expected proxy capacity");
  return VELOCITY_DEFAULT_HEAP_MB + Math.floor(expectedPlayers / 500) * 512;
}

export function velocityJavaMajor(version: string): number {
  if (!isVelocityVersion(version)) throw new Error("Invalid Velocity release");
  return Number(version.split(".")[0]) >= 4 ? 25 : 21;
}

export function velocityJavaArgs(heap: number, jarFile: string): string[] {
  if (!Number.isSafeInteger(heap) || heap < 512 || heap > 65536) throw new Error("Invalid Velocity heap");
  return ["-Xms" + heap + "M", "-Xmx" + heap + "M", "-XX:+UseG1GC", "-XX:+ParallelRefProcEnabled", "-jar", jarFile];
}

/** Velocity's advertised player count is not a hard connection limit. */
export function parseVelocityPlayerCount(raw: string): number | null {
  const clean = raw.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").replace(/§[0-9a-fk-or]/gi, "").trim();
  const match = /^\[[^\r\n]+\bINFO\]:\s+(\d+) players? (?:is|are) currently connected to the proxy\.$/.exec(clean);
  if (!match) return null;
  const count = Number(match[1]);
  return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

/** Snapshot builds are opt-in. Preserve the provider's stable-first order. */
export function selectVelocityVersionOptions(versions: readonly string[], selected: string, showSnapshots = false) {
  const available = versions.filter(version => isVelocityVersion(version) && (showSnapshots || !version.endsWith("-SNAPSHOT")));
  return { available, selected: available.includes(selected) ? selected : available[0] ?? "" };
}
