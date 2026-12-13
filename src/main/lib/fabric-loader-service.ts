import type { FabricLoaderSelection, FabricLoaderCatalog, FabricVersionOption } from "@shared/types";

const META = "https://meta.fabricmc.net/v2";
const TTL = 5 * 60 * 1000;
const MAX_ENTRIES = 64;
const RELEASE = /^\d{1,4}\.\d{1,4}(?:\.\d{1,4})?$/;
// Includes historical +build.N versions and prereleases, without accepting path or shell syntax.
const ARTIFACT_VERSION = /^\d+(?:\.\d+){1,3}(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?(?:\+[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/;

function validArtifact(value: unknown): value is string {
  return typeof value === "string" && value.length <= 64 && ARTIFACT_VERSION.test(value);
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Invalid Fabric metadata");
  }
  return value as Record<string, unknown>;
}

// Older Catalyst records and exports already encode the resolved versions in the launcher filename.
export function fabricVersionsFromJar(game: string, jar: unknown): { fabricLoaderVersion: string; fabricInstallerVersion: string } | undefined {
  if (typeof game !== "string" || !RELEASE.test(game) || typeof jar !== "string") return undefined;
  const prefix = "fabric-server-mc." + game + "-loader.";
  if (!jar.startsWith(prefix) || !jar.endsWith(".jar")) return undefined;
  const parts = jar.slice(prefix.length, -4).split("-launcher.");
  if (parts.length !== 2 || !validArtifact(parts[0]) || !validArtifact(parts[1])) return undefined;
  return { fabricLoaderVersion: parts[0], fabricInstallerVersion: parts[1] };
}

export function parseFabricVersions(data: unknown, nested: boolean): FabricVersionOption[] {
  if (!Array.isArray(data) || data.length === 0 || data.length > 20000) {
    throw new Error("Invalid or empty Fabric metadata");
  }
  const versions = new Map<string, FabricVersionOption>();
  for (const raw of data) {
    const item = nested ? record(record(raw).loader) : record(raw);
    if (!validArtifact(item.version) || typeof item.stable !== "boolean") {
      throw new Error("Invalid Fabric version metadata");
    }
    const previous = versions.get(item.version);
    if (previous && previous.stable !== item.stable) throw new Error("Conflicting Fabric metadata");
    versions.set(item.version, { version: item.version, stable: item.stable });
  }
  // Fabric Meta explicitly returns the newest versions first.
  return [...versions.values()];
}

export function selectFabricVersion(versions: FabricVersionOption[], selection: FabricLoaderSelection): string {
  if (typeof selection !== "string") throw new Error("Invalid Fabric loader selection");
  if (selection !== "stable" && selection !== "latest" && !validArtifact(selection)) {
    throw new Error("Invalid Fabric loader selection");
  }
  const match = selection === "stable" ? versions.find(v => v.stable)
    : selection === "latest" ? versions[0] : versions.find(v => v.version === selection);
  if (!match) throw new Error("Requested Fabric loader version is unavailable for this Minecraft version");
  return match.version;
}

type CacheEntry = { versions: FabricVersionOption[]; timestamp: number };
function copy(versions: FabricVersionOption[]): FabricVersionOption[] {
  return versions.map(v => ({ ...v }));
}

export function createFabricLoaderService(fetcher: typeof fetch = fetch, now = Date.now) {
  const cache = new Map<string, CacheEntry>();
  const pending = new Map<string, Promise<FabricLoaderCatalog>>();

  async function get(key: string, endpoint: string, nested: boolean): Promise<FabricLoaderCatalog> {
    const previous = cache.get(key);
    if (previous && now() - previous.timestamp < TTL) {
      return { versions: copy(previous.versions), stale: false };
    }
    let task = pending.get(key);
    if (!task) {
      task = (async () => {
        try {
          const response = await fetcher(META + endpoint, {
            signal: AbortSignal.timeout(10000), redirect: "error",
            headers: { Accept: "application/json", "User-Agent": "Catalyst (https://github.com/slyphmp4/catalyst)" },
          });
          if (!response.ok) throw new Error("Fabric metadata HTTP " + response.status);
          const versions = parseFabricVersions(await response.json(), nested);
          cache.delete(key);
          cache.set(key, { versions: copy(versions), timestamp: now() });
          while (cache.size > MAX_ENTRIES) {
            const oldest = cache.keys().next().value;
            if (oldest === undefined) break;
            cache.delete(oldest);
          }
          return { versions, stale: false };
        } catch (error) {
          if (previous) return { versions: copy(previous.versions), stale: true };
          throw error;
        }
      })().finally(() => pending.delete(key));
      pending.set(key, task);
    }
    const result = await task;
    return { versions: copy(result.versions), stale: result.stale };
  }

  async function list(minecraftVersion: string): Promise<FabricLoaderCatalog> {
    if (typeof minecraftVersion !== "string" || !RELEASE.test(minecraftVersion)) {
      throw new Error("Invalid Minecraft release version");
    }
    return get("game:" + minecraftVersion, "/versions/loader/" + encodeURIComponent(minecraftVersion), true);
  }

  async function resolve(minecraftVersion: string, selection: FabricLoaderSelection = "stable") {
    const loaders = await list(minecraftVersion);
    if (loaders.stale) throw new Error("Fabric loader metadata is stale; retry when online");
    const loaderVersion = selectFabricVersion(loaders.versions, selection);
    const installers = await get("installer", "/versions/installer", false);
    if (installers.stale) throw new Error("Fabric installer metadata is stale; retry when online");
    const installerVersion = selectFabricVersion(installers.versions, "stable");
    const filename = "fabric-server-mc." + minecraftVersion + "-loader." + loaderVersion + "-launcher." + installerVersion + ".jar";
    const url = META + "/versions/loader/" + [minecraftVersion, loaderVersion, installerVersion].map(encodeURIComponent).join("/") + "/server/jar";
    return { url, filename, jarFile: filename, loaderVersion, installerVersion };
  }

  return { list, resolve };
}

export const fabricLoaderService = createFabricLoaderService();
