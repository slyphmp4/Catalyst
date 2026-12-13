/** A mod's "Done" or profiling output is not Minecraft's startup completion. */
export function isMinecraftReadyLine(line: string): boolean {
  const clean = line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").replace(/§[0-9a-fk-or]/gi, "").trim();
  return /^\[[^\r\n]+\bINFO\](?::\s+|\s+\(Minecraft\)\s+)Done \(\d+(?:\.\d+)?s\)! For help, type "help"\s*$/.test(clean);
}

export function isVelocityListeningLine(line: string): boolean {
  const clean = line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").trim();
  return /^\[[^\r\n]+\bINFO\](?::\s+|\s+\[com\.velocitypowered\.proxy\.network\.ConnectionManager\]:\s+)Listening on .+:\d+\s*$/.test(clean);
}
export function isVelocityReadyLine(line: string): boolean {
  const clean = line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").trim();
  return /^\[[^\r\n]+\bINFO\](?::\s+|\s+\[com\.velocitypowered\.proxy\.Velocity\]:\s+)Done \(\d+(?:[.,]\d+)?\s*s\)!\s*$/.test(clean);
}

export const STARTUP_WARNING_MS = 120_000;
export const GRACEFUL_STOP_TIMEOUT_MS = 15_000;
export const FORCE_STOP_CONFIRM_MS = 5_000;

/** Modded servers may override a command. Do not endlessly issue an unanswered probe. */
export function createTickProbe(interval = 30_000, timeout = 15_000) {
  let sentAt: number | null = null;
  let received = false;
  let disabled = false;
  return {
    shouldSend(now: number): boolean {
      if (disabled) return false;
      if (sentAt !== null && !received) {
        if (now - sentAt >= timeout) disabled = true;
        return false;
      }
      if (sentAt !== null && now - sentAt < interval) return false;
      sentAt = now;
      received = false;
      return true;
    },
    acknowledge() { if (sentAt !== null) { received = true; disabled = false; } },
    isDisabled() { return disabled; },
  };
}
