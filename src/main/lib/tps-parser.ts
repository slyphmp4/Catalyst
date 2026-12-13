export type TpsSample = { value: number; source: "measured" | "estimated" };

/** Vanilla and Fabric can emit command feedback through different console wrappers.
 * Strip only known wrappers; do not interpret a player's chat as telemetry.
 */
export function normalizeTickFeedback(raw: string): string {
  return raw.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "")
    .replace(/§[0-9a-fk-or]/gi, "").trim()
    .replace(/^\[[^\r\n]+\bINFO\](?::\s*|\s+)/, "")
    .replace(/^\(Minecraft\)\s*/, "")
    .replace(/^(?:System chat:\s*)/i, "")
    .trim();
}

export function isTickFeedback(raw: string): boolean {
  return /^(?:Target tick rate:|Average time per tick:|The game is (?:running|frozen|sprinting)|Percentiles:)/i.test(normalizeTickFeedback(raw));
}
export function createTpsParser() {
  let awaitingValues = false;
  let measuredAt = 0;
  let mode: "running" | "frozen" | "sprinting" = "running";
  let modeAt = 0;
  let headerAt = 0;
  const number = (raw: string) => Number(raw.replace(",", "."));
  return (raw: string, now = Date.now()): TpsSample | null => {
    const feedback = normalizeTickFeedback(raw);
    const message = feedback.replace(/^\[[^\]]+\]\s*/,"");
    const header = /^TPS from last .+?:\s*(.*)$/i.exec(message);
    const values = /^\s*\*?(\d+(?:[.,]\d+)?)(?:\s*,\s*\*?\d+(?:[.,]\d+)?){2,4}\s*$/;
    let match: RegExpExecArray | null = null;
    if (header) { awaitingValues = true; headerAt = now; match = values.exec(header[1]); }
    else if (awaitingValues && now - headerAt <= 4000) { match = values.exec(message); }
    if (match) {
      awaitingValues = false;
      const value = number(match[1]);
      if (Number.isFinite(value) && value >= 0 && value <= 10000) { measuredAt = now; return {value,source:"measured"}; }
    }
    // The target duration in the same response is sufficient to estimate TPS,
    // even if the logger split, decorated, or omitted the preceding target-rate line.
    // The target is not itself a measurement.
    for (const rawLine of feedback.split(/\r?\n/)) {
      const line = normalizeTickFeedback(rawLine);
      if (/^The game is (?:running normally|running, but can't keep up)/i.test(line)) { mode = "running"; modeAt = now; }
      else if (/^The game is frozen/i.test(line)) { mode = "frozen"; modeAt = now; }
      else if (/^The game is sprinting/i.test(line)) { mode = "sprinting"; modeAt = now; }
      const average = /^Average time per tick:\s*(\d+(?:[.,]\d+)?)\s*ms\s*\(Target:\s*(\d+(?:[.,]\d+)?)\s*ms\)\s*$/i.exec(line);
      if (!average || (mode !== "running" && now - modeAt <= 15000) || (measuredAt && now - measuredAt <= 25000)) continue;
      const ms = number(average[1]), targetMs = number(average[2]);
      if (!Number.isFinite(ms) || !Number.isFinite(targetMs) || ms < 0 || targetMs <= 0) continue;
      const rate = 1000 / targetMs;
      if (rate > 10000) continue;
      return { value: Math.min(rate, ms > 0 ? 1000 / ms : rate), source:"estimated" };
    }
    return null;
  };
}
export function supportsTickQuery(version: string): boolean {
  const parts = version.split(".").map(Number);
  return parts[0] > 1 || parts[0] === 1 && (parts[1] > 20 || parts[1] === 20 && (parts[2] ?? 0) >= 3);
}
