import type { AnalyticsData, AnalyticsSnapshot } from "@shared/types";

const POINTS = 72;
const LEADERS = 10;
const CLIENTS = 6;

function normalizeClientBrand(brand?: string): string | null {
  if (!brand) return null;
  const value = brand.toLowerCase().trim();
  if (value.includes("lunar")) return "Lunar Client";
  if (value.includes("badlion") || value.includes("blc")) return "Badlion Client";
  if (value.includes("fabric")) return "Fabric";
  if (value.includes("forge") || value.includes("fml")) return "Forge";
  if (value.includes("quilt")) return "Quilt";
  if (value.includes("labymod")) return "LabyMod";
  if (value.includes("feather")) return "Feather";
  if (value === "vanilla" || value === "minecraft" || value === "brand") return "Vanilla";
  return brand;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.slice(0, 128) : "";
}

function number(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function optional(value: unknown): number | undefined {
  return Number.isFinite(value) ? Number(value) : undefined;
}

function overviewOf(o: AnalyticsData["overview"]): AnalyticsData["overview"] {
  const hourlyJoins: Record<string, number> = {};
  for (let hour = 0; hour < 24; hour++) {
    const value = o.hourlyJoins?.[hour] ?? o.hourlyJoins?.[String(hour).padStart(2, "0")];
    if (Number.isFinite(value)) hourlyJoins[hour] = number(value);
  }
  return {
    currentOnline: number(o.currentOnline), peakOnline: number(o.peakOnline),
    uniquePlayers: number(o.uniquePlayers), totalJoins: number(o.totalJoins),
    newPlayers: number(o.newPlayers), returningPlayers: number(o.returningPlayers),
    averagePlayTimeSeconds: number(o.averagePlayTimeSeconds),
    totalChatMessages: number(o.totalChatMessages), totalCommandsExecuted: number(o.totalCommandsExecuted),
    totalBlocksPlaced: number(o.totalBlocksPlaced), totalBlocksBroken: number(o.totalBlocksBroken),
    totalDeaths: number(o.totalDeaths), totalKills: number(o.totalKills),
    currentTps: optional(o.currentTps), currentMspt: optional(o.currentMspt),
    memoryUsedMB: optional(o.memoryUsedMB), memoryMaxMB: optional(o.memoryMaxMB),
    serverStartTime: text(o.serverStartTime), hourlyJoins,
  };
}

function recent<T>(points?: T[]): T[] {
  return Array.isArray(points) ? points.slice(-POINTS).filter(p => p && typeof p === "object") : [];
}

function tracking(config: AnalyticsData["trackingConfig"]) {
  if (!config) return undefined;
  const keys = [
    "track-player-joins", "track-player-versions", "track-player-clients", "track-geolocation",
    "track-os", "track-tps", "track-ram", "track-playtime", "track-fps",
  ] as const;
  return Object.fromEntries(keys.map(key => [key, config[key] === true])) as AnalyticsData["trackingConfig"];
}

/** Bound both the worker message and IPC payload, including unknown plugin fields. */
export function summarizeAnalytics(data: AnalyticsData): AnalyticsSnapshot {
  if (!data?.overview || typeof data.overview !== "object" || Array.isArray(data.overview) ||
      !Array.isArray(data.players) || !text(data.lastUpdated)) {
    throw new Error("Incomplete analytics file");
  }

  const clients = Array.isArray(data.clients) ? data.clients.slice(0, CLIENTS)
    .filter(c => text(c?.client) && Number.isFinite(c.count))
    .map(c => ({ client: text(c.client), count: c.count })) : [];
  const counts = new Map<string, number>();
  const players: AnalyticsSnapshot["players"] = [];
  let profileCount = 0;
  for (const player of data.players) {
    if (!player || typeof player !== "object" || !text(player.uuid)) continue;
    profileCount++;
    if (!clients.length) {
      const client = normalizeClientBrand(text(player.clientBrand));
      if (client) counts.set(client, (counts.get(client) ?? 0) + 1);
    }
    // Insert at most ten candidates, retaining plugin order for equal play times.
    const seconds = number(player.totalPlayTimeSeconds);
    if (players.length === LEADERS && players[LEADERS - 1].totalPlayTimeSeconds >= seconds) continue;
    let index = players.length;
    while (index && players[index - 1].totalPlayTimeSeconds < seconds) index--;
    players.splice(index, 0, {
      uuid: text(player.uuid), name: text(player.name), online: player.online === true,
      clientVersion: text(player.clientVersion) || undefined, totalPlayTimeSeconds: seconds,
    });
    if (players.length > LEADERS) players.pop();
  }
  if (!clients.length) {
    for (const [client, count] of counts) {
      let i = clients.length;
      while (i && clients[i - 1].count < count) i--;
      if (i < CLIENTS) clients.splice(i, 0, { client, count });
      if (clients.length > CLIENTS) clients.pop();
    }
  }

  return {
    overview: overviewOf(data.overview), profileCount, players, clients,
    lastUpdated: text(data.lastUpdated), trackingConfig: tracking(data.trackingConfig),
    timeline: recent(data.timeline).map(p => ({ timestamp: text(p.timestamp), players: number(p.players) })),
    tps: recent(data.tps).map(p => ({ timestamp: text(p.timestamp), tps: number(p.tps) })),
    mspt: recent(data.mspt).map(p => ({ timestamp: text(p.timestamp), mspt: number(p.mspt) })),
    memory: recent(data.memory).map(p => ({
      timestamp: text(p.timestamp), usedMB: number(p.usedMB), maxMB: number(p.maxMB),
    })),
  };
}
