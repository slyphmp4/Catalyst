import { cardboardCatalog, createCardboardCatalog } from "./cardboard-catalog";
import type { ServerVersionCatalog } from "@shared/types";
import { isVelocityVersion } from "@shared/velocity-policy";

const sources = {
  Vanilla: "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json",
  Fabric: "https://meta.fabricmc.net/v2/versions/game",
  Paper: "https://fill.papermc.io/v3/projects/paper",
  Velocity: "https://fill.papermc.io/v3/projects/velocity",
  Purpur: "https://api.purpurmc.org/v2/purpur",
} as const;
type Platform = keyof typeof sources;
const USER_AGENT = "Catalyst/1.3.0 (https://github.com/slyphmp4/catalyst)";
const TTL_MS = 5 * 60 * 1000;

function isPlatform(value: string): value is Platform {
  return Object.prototype.hasOwnProperty.call(sources, value);
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid version catalog response");
  return value as Record<string, unknown>;
}

function asArray(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error("Invalid version catalog response");
  return value;
}

function numericRelease(value: unknown): value is string {
  return typeof value === "string" && /^\d{1,4}\.\d{1,4}(?:\.\d{1,4})?$/.test(value);
}

function compareVersions(a: string, b: string): number {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const diff = (y[i] ?? 0) - (x[i] ?? 0);
    if (diff) return diff;
  }
  return b.localeCompare(a);
}

export function parseServerVersions(platform: Platform, data: unknown): string[] {
  let versions: unknown[];
  switch (platform) {
    case "Vanilla":
      versions = asArray(asRecord(data).versions).map(asRecord)
        .filter(item => item.type === "release").map(item => item.id);
      break;
    case "Fabric":
      versions = asArray(data).map(asRecord).filter(item => item.stable === true).map(item => item.version);
      break;
    case "Velocity":
    case "Paper":
      versions = Object.values(asRecord(asRecord(data).versions)).flatMap(asArray);
      break;
    case "Purpur":
      versions = asArray(asRecord(data).versions);
      break;
  }
  if (platform === "Velocity") {
    const result = [...new Set(versions.filter(isVelocityVersion))].sort((a,b) =>
      Number(a.endsWith("-SNAPSHOT")) - Number(b.endsWith("-SNAPSHOT")) || compareVersions(a.replace(/-SNAPSHOT$/, ""), b.replace(/-SNAPSHOT$/, "")));
    if (!result.length) throw new Error("No supported Velocity versions");
    return result;
  }
  // Keep the existing supported legacy floor. The provider determines availability.
  const result = Array.from(new Set(versions.filter(numericRelease).filter(version => {
    const [major, minor, patch = 0] = version.split(".").map(Number);
    return major >= 26 || (major === 1 && (minor > 7 || (minor === 7 && patch >= 10)));
  }))).sort(compareVersions);
  if (!result.length) throw new Error("No supported releases returned by " + platform);
  return result;
}

export function createServerVersionCatalog(fetcher: typeof fetch = fetch, now = Date.now) {
  const hybrid = fetcher === fetch && now === Date.now ? cardboardCatalog : createCardboardCatalog(fetcher, now);
  const cache = new Map<Platform, { versions: string[]; timestamp: number }>();
  const pending = new Map<Platform, Promise<ServerVersionCatalog>>();
  return async (platform: string): Promise<ServerVersionCatalog> => {
    if (platform === "Cardboard") return { versions: [...(await hybrid()).keys()].sort(compareVersions), stale: false };
    if (typeof platform !== "string" || !isPlatform(platform)) throw new Error("Unsupported server platform");
    const previous = cache.get(platform);
    if (previous && now() - previous.timestamp < TTL_MS) {
      return { versions: [...previous.versions], stale: false };
    }
    const existing = pending.get(platform);
    if (existing) {
      const result = await existing;
      return { versions: [...result.versions], stale: result.stale };
    }
    const task = (async () => {
      try {
        const response = await fetcher(sources[platform], {
          signal: AbortSignal.timeout(8000), redirect: "error",
          headers: { Accept: "application/json", "User-Agent": USER_AGENT },
        });
        if (!response.ok) throw new Error("Version catalog HTTP " + response.status);
        const versions = parseServerVersions(platform, await response.json());
        cache.set(platform, { versions: [...versions], timestamp: now() });
        return { versions, stale: false };
      } catch (error) {
        if (previous) return { versions: [...previous.versions], stale: true };
        throw error;
      }
    })().finally(() => pending.delete(platform));
    pending.set(platform, task);
    return task;
  };
}

export const listServerVersions = createServerVersionCatalog();
