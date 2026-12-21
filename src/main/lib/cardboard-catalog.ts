// Pin publisher identities, never a particular build. Upstream links to Modrinth
// from https://cardboardpowered.org/download/ (its GitHub releases are empty).
export const CARDBOARD = "MLYQ9VGP";
export const FABRIC_API = "P7dR8mSH";
export const ICOMMON = "SVKv1SZo";
const FORK = "slyphmp4/Cardboard";
const GITHUB = "https://github.com/" + FORK + "/releases/download/";
const headers = { "User-Agent": "Catalyst (https://github.com/slyphmp4/catalyst)", Accept: "application/json" };

export function cardboardSource(game: string) {
  if (/^26\.[234]$/.test(game)) return "fork";
  if (/^(?:26\.1|1\.\d{1,3})(?:\.\d{1,3})?$/.test(game)) return "official";
  return undefined;
}

export type Artifact = {
  version: string;
  url: string;
  size: number;
  digest: string;
  projectId?: string;
  versionId?: string;
  required?: { project_id?: string; version_id?: string }[];
};
type Release = {
  draft: boolean; prerelease: boolean; tag_name: string;
  assets: { name: string; state: string; browser_download_url: string; digest: string; size: number }[];
};
type Version = {
  id: string; project_id: string; version_type: string; version_number: string; date_published: string;
  loaders: string[]; game_versions: string[]; status?: string;
  files: { primary?: boolean; filename: string; hashes: { sha512?: string }; url: string; size: number }[];
  dependencies?: { project_id?: string; version_id?: string; dependency_type: string }[];
};

const validSize = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 128 * 1024 ** 2;
export function forkBuilds(releases: Release[]) {
  const builds = new Map<string, Artifact>();
  for (const release of releases) {
    const match = /^v?((26\.[234])\.(\d{1,8}))$/.exec(release.tag_name);
    if (!match || release.draft !== false || release.prerelease !== false) continue;
    const [, version, game, patch] = match;
    const name = "Cardboard-" + version + ".jar";
    const assets = release.assets.filter(file => file.name === name && file.state === "uploaded");
    const file = assets[0];
    if (assets.length !== 1 || file.browser_download_url !== GITHUB + release.tag_name + "/" + name ||
        !validSize(file.size) || !/^sha256:[0-9a-f]{64}$/i.test(file.digest)) continue;
    const previous = builds.get(game);
    if (!previous || Number(previous.version.split(".")[2]) < Number(patch)) {
      builds.set(game, { version, url: file.browser_download_url, size: file.size, digest: file.digest.slice(7).toLowerCase() });
    }
  }
  return builds;
}

export function stableMods(versions: Version[], project: string) {
  const byGame = new Map<string, Artifact[]>();
  for (const item of [...versions].sort((a,b) => Date.parse(b.date_published) - Date.parse(a.date_published))) {
    if (item.project_id !== project || item.version_type !== "release" || (item.status && item.status !== "listed") ||
        !/^[a-zA-Z0-9]+$/.test(item.id) || !item.version_number || !Number.isFinite(Date.parse(item.date_published)) ||
        !Array.isArray(item.loaders) || !item.loaders.includes("fabric") || !Array.isArray(item.game_versions)) continue;
    const files = item.files.filter(f => /\.jar$/i.test(f.filename) && !/-(?:sources|dev|javadoc)\.jar$/i.test(f.filename));
    const file = files.length === 1 ? files[0] : files.find(f => f.primary);
    const digest = file?.hashes?.sha512;
    if (!file || !digest || !/^[0-9a-f]{128}$/i.test(digest) || !validSize(file.size) ||
        !file.url.startsWith("https://cdn.modrinth.com/data/" + project + "/versions/")) continue;
    for (const game of item.game_versions) {
      if (!cardboardSource(game)) continue;
      const list = byGame.get(game) ?? [];
      list.push({ version: item.version_number, projectId: project, versionId: item.id,
        url: file.url, digest, size: file.size, required: item.dependencies?.filter(d => d.dependency_type === "required") });
      byGame.set(game, list);
    }
  }
  return byGame;
}

async function json<T>(url: string, fetcher: typeof fetch): Promise<T[]> {
  const res = await fetcher(url, { signal: AbortSignal.timeout(30000), redirect: "error", headers });
  if (!res.ok) throw new Error(new URL(url).hostname + " returned HTTP " + res.status);
  const items = await res.json();
  if (!Array.isArray(items)) throw new Error("Unexpected Cardboard catalog response");
  return items as T[];
}

export async function modBuilds(project: string, fetcher: typeof fetch = fetch) {
  const url = "https://api.modrinth.com/v2/project/" + project + "/version?loaders=%5B%22fabric%22%5D";
  return stableMods(await json<Version>(url, fetcher), project);
}

async function fetchFork(fetcher: typeof fetch) {
  const releases: Release[] = [];
  for (let page = 1; page <= 20; page++) {
    const data = await json<Release>("https://api.github.com/repos/" + FORK + "/releases?per_page=100&page=" + page, fetcher);
    releases.push(...data);
    if (data.length < 100) return forkBuilds(releases);
  }
  throw new Error("Too many Cardboard releases to verify");
}

export type CardboardBuild = { card: Artifact; apis: Artifact[] };
export function createCardboardCatalog(fetcher: typeof fetch = fetch, now = Date.now) {
  let pending: Promise<Map<string, CardboardBuild>> | undefined;
  let cache: { expires: number; builds: Map<string, CardboardBuild> } | undefined;
  async function load() {
    const [games, api, [fork, upstream]] = await Promise.all([
      json<{ stable: boolean; version: string }>("https://meta.fabricmc.net/v2/versions/game", fetcher),
      modBuilds(FABRIC_API, fetcher),
      Promise.allSettled([fetchFork(fetcher), modBuilds(CARDBOARD, fetcher)]),
    ]);
    const builds = new Map<string, CardboardBuild>();
    for (const {stable, version} of games) {
      if (!stable) continue;
      const source = cardboardSource(version);
      const card = source === "fork" && fork.status === "fulfilled" ? fork.value.get(version)
        : source === "official" && upstream.status === "fulfilled" ? upstream.value.get(version)?.[0] : undefined;
      const apis = api.get(version);
      if (card && apis?.length) builds.set(version, { card, apis });
    }
    if (!builds.size) {
      if (fork.status === "rejected") throw fork.reason;
      if (upstream.status === "rejected") throw upstream.reason;
      throw new Error("No stable Cardboard builds with a matching Fabric API");
    }
    // A provider outage must never switch the publisher for a Minecraft release.
    if (fork.status === "fulfilled" && upstream.status === "fulfilled") cache = { expires: now() + 300000, builds };
    return builds;
  }
  return async () => {
    if (cache && now() < cache.expires) return cache.builds;
    return pending ??= load().finally(() => { pending = undefined; });
  };
}

export const cardboardCatalog = createCardboardCatalog((input, init) => fetch(input, init));
