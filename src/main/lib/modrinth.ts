import path from "path";
import fs from "fs/promises";
import crypto from "crypto";
import { assertVelocityPluginJar } from "./velocity-plugin";
import { downloadModrinthFile } from "./modrinth-download";
import { planFabricDependencies, type DependencyReference } from "./modrinth-dependency-resolver";
import { assertFabricModCompatibility, type FabricRuntime } from "./fabric-mod-compatibility";
import type { FabricInstallPreview, FabricInstallPlanEntry } from "@shared/types";
import { supportsServer } from "@shared/modrinth-server-policy";

import { resolveSafeServerPath, sanitizeDownloadFileName, assertRegularServerFile } from "./safety";
import { assertNoPendingRestore } from "./restore-guard";
import { AddonChange, commitAddonChanges, ensureAddonDirectory } from "./addon-transaction";

const MODRINTH_API_BASE = "https://api.modrinth.com/v2";
const META_DIR_NAME = ".catalyst";
const MANIFEST_NAME = "modrinth.json";
const MODRINTH_CACHE_TTL_MS = 5 * 60 * 1000;
const activeMutations = new Set<string>();

function reserveMutation(serverPath: string): (() => void) | null {
  const key = path.resolve(serverPath);
  const normalized = process.platform === "win32" || process.platform === "darwin" ? key.toLowerCase() : key;
  if (activeMutations.has(normalized)) return null;
  activeMutations.add(normalized);
  return () => { activeMutations.delete(normalized); };
}

async function createTransactionDir(serverPath: string): Promise<string> {
  await assertNoPendingRestore(serverPath);
  const meta = resolveSafeServerPath(serverPath, META_DIR_NAME);
  await ensureAddonDirectory(meta);
  return fs.mkdtemp(path.join(meta, "addon-transaction-"));
}

async function cleanupTransaction(dir: string | undefined, preserve: boolean): Promise<void> {
  if (dir && !preserve) await fs.rm(dir, { recursive: true, force: true }).catch(console.warn);
}

export type ModrinthProjectType = "plugin" | "mod";

export type ModrinthSearchParams = {
  query: string;
  projectType: ModrinthProjectType;
  loader?: string;
  gameVersion?: string;
  limit?: number;
  offset?: number;
  sort?: "relevance" | "downloads" | "updated" | "newest";
};

export type ModrinthSearchHit = {
  projectId: string;
  slug: string;
  title: string;
  description: string;
  iconUrl?: string;
  categories?: string[];
  clientSide?: string;
  serverSide?: string;
  downloads: number;
  follows: number;
  author: string;
  dateModified: string;
};

export type ModrinthSearchResult = {
  hits: ModrinthSearchHit[];
  totalHits: number;
};

export type ModrinthInstallRequest = {
  projectId: string;
  projectType: ModrinthProjectType;
  loader?: string;
  gameVersion?: string;
  versionId?: string;
  approvedPlan?: string;
  title?: string;
  slug?: string;
  iconUrl?: string;
};

export type ModrinthVersionOption = {
  id: string;
  name: string;
  versionNumber: string;
  versionType: "release" | "beta" | "alpha";
  datePublished: string;
  loaders: string[];
  gameVersions: string[];
  fileName: string;
  fileSize?: number;
};

export type ModrinthInstallEntry = {
  projectId: string;
  versionId: string;
  fileName: string;
  title: string;
  slug?: string;
  iconUrl?: string;
  projectType: ModrinthProjectType;
  loader?: string;
  gameVersion?: string;
  installedAt: string;
};

export type ModrinthInstallResult = {
  success: boolean;
  entry?: ModrinthInstallEntry;
  error?: string;
};

export type ModrinthUpdateResult = {
  success: boolean;
  updated: boolean;
  entry?: ModrinthInstallEntry;
  error?: string;
};

export type ModrinthGalleryImage = {
  url: string;
  title?: string;
  description?: string;
  featured?: boolean;
};

export type ModrinthProjectDetails = {
  projectId: string;
  slug: string;
  title: string;
  description: string;
  body: string;
  iconUrl?: string;
  downloads: number;
  followers: number;
  clientSide?: string;
  serverSide?: string;
  categories?: string[];
  projectUrl?: string;
  sourceUrl?: string;
  issuesUrl?: string;
  wikiUrl?: string;
  gallery: ModrinthGalleryImage[];
};

type ModrinthVersionFile = {
  url: string;
  filename: string;
  primary?: boolean;
  size?: number;
  hashes?: {
    sha1?: string;
    sha512?: string;
  };
};

type ModrinthVersionDependency = DependencyReference;

type ModrinthVersion = {
  id: string;
  project_id?: string;
  name: string;
  version_number: string;
  version_type: "release" | "beta" | "alpha";
  date_published: string;
  loaders: string[];
  game_versions: string[];
  files: ModrinthVersionFile[];
  dependencies?: ModrinthVersionDependency[];
};

type CacheEntry<T> = {
  expiresAt: number;
  value: T;
};

const versionCache = new Map<string, CacheEntry<ModrinthVersion[]>>();
const versionRequests = new Map<string, Promise<ModrinthVersion[]>>();
const projectCache = new Map<string, CacheEntry<ModrinthProjectDetails>>();
const projectRequests = new Map<string, Promise<ModrinthProjectDetails>>();

function getCacheEntry<T>(cache: Map<string, CacheEntry<T>>, key: string): T | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    cache.delete(key);
    return null;
  }
  return entry.value;
}

function setCacheEntry<T>(cache: Map<string, CacheEntry<T>>, key: string, value: T): void {
  cache.set(key, {
    expiresAt: Date.now() + MODRINTH_CACHE_TTL_MS,
    value,
  });
}

function buildVersionsUrl(projectId: string, loader?: string, gameVersion?: string): URL {
  const url = new URL(`${MODRINTH_API_BASE}/project/${projectId}/version`);
  if (loader) {
    url.searchParams.set("loaders", JSON.stringify([loader]));
  }
  if (gameVersion) {
    url.searchParams.set("game_versions", JSON.stringify([gameVersion]));
  }
  return url;
}

async function fetchModrinthVersions(
  projectId: string,
  loader?: string,
  gameVersion?: string
): Promise<ModrinthVersion[]> {
  const cacheKey = `${projectId}:${loader ?? "any"}:${gameVersion ?? "any"}`;
  const cached = getCacheEntry(versionCache, cacheKey);
  if (cached) return cached;

  const inFlight = versionRequests.get(cacheKey);
  if (inFlight) return inFlight;

  const request = fetch(buildVersionsUrl(projectId, loader, gameVersion).toString(), {
    headers: {
      "User-Agent": "Catalyst/1.0 (Modrinth API)",
    },
  })
    .then(async (res) => {
      if (!res.ok) {
        throw new Error(`Modrinth versions failed: ${res.status}`);
      }

      const versions = (await res.json()) as ModrinthVersion[];
      versions.sort((a, b) =>
        new Date(b.date_published).getTime() - new Date(a.date_published).getTime()
      );
      setCacheEntry(versionCache, cacheKey, versions);
      return versions;
    })
    .finally(() => {
      versionRequests.delete(cacheKey);
    });

  versionRequests.set(cacheKey, request);
  return request;
}

async function fetchModrinthProject(projectId: string): Promise<ModrinthProjectDetails> {
  const cached = getCacheEntry(projectCache, projectId);
  if (cached) return cached;

  const inFlight = projectRequests.get(projectId);
  if (inFlight) return inFlight;

  const request = fetch(`${MODRINTH_API_BASE}/project/${projectId}`, {
    headers: {
      "User-Agent": "Catalyst/1.0 (Modrinth API)",
    },
  })
    .then(async (projectRes) => {
      if (!projectRes.ok) {
        throw new Error(`Modrinth project failed: ${projectRes.status}`);
      }

      const project = (await projectRes.json()) as {
        slug: string;
        title: string;
        description: string;
        body: string;
        icon_url?: string;
        downloads: number;
        followers: number;
        client_side?: string;
        server_side?: string;
        categories?: string[];
        project_url?: string;
        source_url?: string;
        issues_url?: string;
        wiki_url?: string;
        gallery?: Array<{
          url: string;
          title?: string;
          description?: string;
          featured?: boolean;
        }>;
      };

      const gallery: ModrinthGalleryImage[] = (project.gallery || []).map((item) => ({
        url: item.url,
        title: item.title,
        description: item.description,
        featured: item.featured,
      }));

      const detail: ModrinthProjectDetails = {
        projectId,
        slug: project.slug,
        title: project.title,
        description: project.description,
        body: project.body,
        iconUrl: project.icon_url,
        downloads: project.downloads,
        followers: project.followers,
        clientSide: project.client_side,
        serverSide: project.server_side,
        categories: project.categories,
        projectUrl: project.project_url,
        sourceUrl: project.source_url,
        issuesUrl: project.issues_url,
        wikiUrl: project.wiki_url,
        gallery,
      };

      setCacheEntry(projectCache, projectId, detail);
      return detail;
    })
    .finally(() => {
      projectRequests.delete(projectId);
    });

  projectRequests.set(projectId, request);
  return request;
}

export async function listModrinthVersions(
  projectId: string,
  loader?: string,
  gameVersion?: string
): Promise<ModrinthVersionOption[]> {
  let versions = await fetchModrinthVersions(projectId, loader, loader === "velocity" ? undefined : gameVersion);
  if (loader === "velocity") versions = versions.filter(version => version.loaders?.includes("velocity"));
  if (loader !== "velocity" && versions.length === 0 && gameVersion) {
    versions = await fetchModrinthVersions(projectId, loader);
  }
  if (loader !== "velocity" && versions.length === 0 && loader) {
    versions = await fetchModrinthVersions(projectId, undefined, gameVersion);
  }
  if (loader !== "velocity" && versions.length === 0) {
    versions = await fetchModrinthVersions(projectId);
  }
  return versions.map((version) => {
    const file = version.files.find((f) => f.primary) ?? version.files[0];
    return {
      id: version.id,
      name: version.name,
      versionNumber: version.version_number,
      versionType: version.version_type,
      datePublished: version.date_published,
      loaders: version.loaders ?? [],
      gameVersions: version.game_versions ?? [],
      fileName: file?.filename ?? "No primary file",
      fileSize: file?.size,
    };
  });
}

function getManifestPath(serverPath: string): string {
  return resolveSafeServerPath(serverPath, path.join(META_DIR_NAME, MANIFEST_NAME));
}

async function readManifest(serverPath: string): Promise<ModrinthInstallEntry[]> {
  const manifestPath = getManifestPath(serverPath);
  try {
    const info = await assertRegularServerFile(manifestPath);
    if (info.size > 8 * 1024 * 1024) throw new Error("Modrinth manifest exceeds size limit");
    const content = await fs.readFile(manifestPath, "utf-8");
    const entries = JSON.parse(content) as ModrinthInstallEntry[];
    if (!Array.isArray(entries) || entries.some(entry => !entry || typeof entry.projectId !== "string" || !entry.projectId ||
        typeof entry.versionId !== "string" || !entry.versionId ||
        typeof entry.fileName !== "string" || !entry.fileName.toLowerCase().endsWith(".jar") || !["mod", "plugin"].includes(entry.projectType))) {
      throw new Error("Invalid Modrinth manifest");
    }
    const ids = new Set<string>();
    const filenames = new Set<string>();
    for (const entry of entries) {
      const file = sanitizeDownloadFileName(entry.fileName);
      const key = entry.projectType + "/" + (process.platform === "win32" || process.platform === "darwin" ? file.toLowerCase() : file);
      if (ids.has(entry.projectId) || filenames.has(key)) throw new Error("Conflicting Modrinth manifest entries");
      ids.add(entry.projectId);
      filenames.add(key);
    }
    return entries;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

async function writeManifest(
  serverPath: string,
  entries: ModrinthInstallEntry[]
): Promise<void> {
  const manifestPath = getManifestPath(serverPath);
  const metaDir = path.dirname(manifestPath);
  await ensureAddonDirectory(metaDir);
  try { await assertRegularServerFile(manifestPath); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  const temporary = path.join(metaDir, ".manifest-" + crypto.randomUUID() + ".tmp");
  try {
    await fs.writeFile(temporary, JSON.stringify(entries, null, 2), { encoding: "utf-8", flag: "wx" });
    await fs.rename(temporary, manifestPath);
  } finally {
    await fs.rm(temporary, { force: true }).catch(console.warn);
  }
}

function getInstallFolder(projectType: ModrinthProjectType): string {
  return projectType === "plugin" ? "plugins" : "mods";
}

function getSafeInstallPath(installDir: string, fileName: string): { fileName: string; filePath: string } {
  const safeFileName = sanitizeDownloadFileName(fileName);
  if (!safeFileName.toLowerCase().endsWith(".jar")) throw new Error("Add-on must be a JAR file");
  const filePath = resolveSafeServerPath(installDir, safeFileName);
  return { fileName: safeFileName, filePath };
}

function buildFacets(
  params: ModrinthSearchParams,
  options?: { includeLoader?: boolean; includeVersion?: boolean }
): string {
  const facets: string[][] = [];
  facets.push([`project_type:${params.projectType}`]);
  if (params.projectType === "mod") facets.push(["server_side:required", "server_side:optional"]);
  if (params.gameVersion && params.loader !== "velocity" && options?.includeVersion !== false) {
    facets.push([`versions:${params.gameVersion}`]);
  }
  if (params.loader && options?.includeLoader !== false) {
    facets.push([`categories:${params.loader}`]);
  }
  return JSON.stringify(facets);
}

export async function searchModrinthProjects(
  params: ModrinthSearchParams
): Promise<ModrinthSearchResult> {
  const trySearch = async (facets: string) => {
    const rawLimit = Number(params.limit ?? 20);
    const rawOffset = Number(params.offset ?? 0);
    const limit = Number.isFinite(rawLimit)
      ? Math.max(1, Math.min(100, Math.floor(rawLimit)))
      : 20;
    const offset = Number.isFinite(rawOffset)
      ? Math.max(0, Math.floor(rawOffset))
      : 0;
    const url = new URL(`${MODRINTH_API_BASE}/search`);
    url.searchParams.set("query", params.query || "");
    url.searchParams.set("limit", String(limit));
    url.searchParams.set("offset", String(offset));
    url.searchParams.set("index", params.sort ?? "relevance");
    url.searchParams.set("facets", facets);

    const res = await fetch(url.toString(), {
      headers: {
        "User-Agent": "Catalyst/1.0 (Modrinth API)",
      },
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Modrinth search failed: ${res.status} ${body}`);
    }

    return (await res.json()) as {
    hits: Array<{
      project_id: string;
      slug: string;
      title: string;
      description: string;
      icon_url?: string;
      categories?: string[];
      client_side?: string;
      server_side?: string;
      downloads: number;
      follows: number;
      author: string;
      date_modified: string;
    }>;
      total_hits: number;
    };
  };

  let data: Awaited<ReturnType<typeof trySearch>>;

  try {
    data = await trySearch(buildFacets(params));
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    if (params.projectType !== "mod" && params.loader !== "velocity" && message.includes("400")) {
      try {
        data = await trySearch(buildFacets(params, { includeLoader: false }));
      } catch (innerErr) {
        const innerMessage = innerErr instanceof Error ? innerErr.message : "";
        if (innerMessage.includes("400")) {
          data = await trySearch(
            buildFacets(params, { includeLoader: false, includeVersion: false })
          );
        } else {
          throw innerErr;
        }
      }
    } else {
      throw err;
    }
  }

  return {
    hits: data.hits.filter(hit => (params.projectType !== "mod" || supportsServer(hit.server_side)) && (params.loader !== "velocity" || hit.categories?.includes("velocity"))).map((hit) => ({
      projectId: hit.project_id,
      slug: hit.slug,
      title: hit.title,
      description: hit.description,
      iconUrl: hit.icon_url,
      categories: hit.categories,
      clientSide: hit.client_side,
      serverSide: hit.server_side,
      downloads: hit.downloads,
      follows: hit.follows,
      author: hit.author,
      dateModified: hit.date_modified,
    })),
    totalHits: data.total_hits,
  };
}

export async function getModrinthProjectDetails(
  projectId: string
): Promise<ModrinthProjectDetails> {
  return fetchModrinthProject(projectId);
}

async function getLatestVersion(
  projectId: string,
  loader?: string,
  gameVersion?: string
): Promise<ModrinthVersion> {
  const fetched = await fetchModrinthVersions(projectId, loader, loader === "velocity" ? undefined : gameVersion);
  const versions = loader === "velocity" ? fetched.filter(version => version.loaders?.includes("velocity")) : fetched;
  if (versions.length === 0) {
    throw new Error("No compatible versions found");
  }

  return versions[0];
}

async function getVersionById(
  projectId: string,
  versionId: string,
  loader?: string,
  _gameVersion?: string
): Promise<ModrinthVersion> {
  const versions = await fetchModrinthVersions(projectId);
  const version = versions.find((candidate) => candidate.id === versionId);
  if (!version) {
    throw new Error("Selected version was not found on Modrinth");
  }
  if (loader === "velocity" && !version.loaders?.includes("velocity")) throw new Error("Selected plugin version does not support Velocity");
  return version;
}


export async function listModrinthInstalls(
  serverPath: string,
  projectType: ModrinthProjectType
): Promise<ModrinthInstallEntry[]> {
  const entries = await readManifest(serverPath);
  const filtered: ModrinthInstallEntry[] = [];

  for (const entry of entries) {
    if (entry.projectType !== projectType) continue;
    try {
      const filePath = resolveSafeServerPath(serverPath, path.join(getInstallFolder(entry.projectType), sanitizeDownloadFileName(entry.fileName)));
      await assertRegularServerFile(filePath);
      filtered.push(entry);
    } catch {
      // Skip missing file
    }
  }

  return filtered;
}

async function resolveFabricPlan(
  serverPath: string,
  request: ModrinthInstallRequest,
  version: ModrinthVersion,
  entries: ModrinthInstallEntry[],
  runtime?: FabricRuntime
) {
  if (!request.gameVersion || !/^[A-Za-z0-9]{1,64}$/.test(request.projectId)) throw new Error("Invalid Fabric install context");
  if (entries.some(e => e.projectId === request.projectId && e.projectType !== "mod")) throw new Error("Add-on type mismatch");
  const installed = entries.filter(e => e.projectType === "mod");
  for (const entry of installed) {
    const file = resolveSafeServerPath(serverPath, path.join("mods", sanitizeDownloadFileName(entry.fileName)));
    await assertRegularServerFile(file);
  }
  const plan = await planFabricDependencies({ projectId: request.projectId, version }, installed, request.gameVersion, {
    list: project => fetchModrinthVersions(project, "fabric", request.gameVersion),
    exact: async id => {
      const response = await fetch(MODRINTH_API_BASE + "/version/" + encodeURIComponent(id), {
        signal: AbortSignal.timeout(15000), redirect: "error", headers: { "User-Agent": "Catalyst/1.0 (Modrinth API)" }
      });
      if (!response.ok) throw new Error("Modrinth version lookup failed: " + response.status);
      return await response.json() as ModrinthVersion;
    },
    serverAllowed: async project => {
      const details = await fetchModrinthProject(project);
      return supportsServer(details.serverSide);
    },
  });
  const previewEntries: FabricInstallPlanEntry[] = [];
  for (const node of plan) {
    const detail = await fetchModrinthProject(node.projectId);
    previewEntries.push({ projectId: node.projectId, versionId: node.version.id, title: detail.title, versionNumber: node.version.version_number, action: node.action });
  }
  // Bind the approved preview to exact artifacts, installed state and runtime.
  const token = crypto.createHash("sha256").update(JSON.stringify({
    runtime, game: request.gameVersion, root: request.projectId,
    installed: entries.map(e => [e.projectId,e.versionId,e.fileName]).sort((a,b) => a[0].localeCompare(b[0])),
    plan: plan.map(n => [n.projectId,n.version.id,n.action,n.version.files.map(f => [f.filename,f.hashes?.sha1,f.hashes?.sha512,f.size,f.url,f.primary])]),
  })).digest("hex");
  const selected = previewEntries.find(entry => entry.projectId === request.projectId);
  if (!selected) throw new Error("Missing selected project in dependency plan");
  return { plan, preview: { token, selected, dependencies: previewEntries.filter(entry => entry.projectId !== request.projectId), warnings: [] as string[] } };
}

export async function previewFabricInstall(serverPath: string, request: ModrinthInstallRequest, runtime: FabricRuntime): Promise<FabricInstallPreview> {
  await assertNoPendingRestore(serverPath);
  if (!request.versionId || !/^[A-Za-z0-9]{1,64}$/.test(request.projectId)) throw new Error("Select an exact Fabric mod version");
  await assertServerModProject(request.projectId);
  const version = await getVersionById(request.projectId, request.versionId);
  const entries = await readManifest(serverPath);
  const { plan, preview } = await resolveFabricPlan(serverPath, request, version, entries, runtime);
  const transactionDir = await createTransactionDir(serverPath);
  try {
    const changes: AddonChange[] = [];
    await stageFabricPlan(serverPath, request, plan, entries, transactionDir, changes, true);
    preview.warnings = await assertFabricModCompatibility(serverPath, runtime, changes);
    return preview;
  } finally { await cleanupTransaction(transactionDir, false); }
}

async function installFabricPlan(
  serverPath: string, request: ModrinthInstallRequest, version: ModrinthVersion, entries: ModrinthInstallEntry[],
  transactionDir: string, changes: AddonChange[], runtime?: FabricRuntime
): Promise<ModrinthInstallEntry> {
  const { plan, preview } = await resolveFabricPlan(serverPath, request, version, entries, runtime);
  if (runtime && request.approvedPlan !== preview.token) throw new Error("Dependency plan changed or was not approved. Review the plan again.");
  await stageFabricPlan(serverPath, request, plan, entries, transactionDir, changes);
  if (runtime) {
    const warnings = await assertFabricModCompatibility(serverPath, runtime, changes);
    if (warnings.length) console.warn("Fabric compatibility warnings:", warnings);
  }
  const entry = entries.find(e => e.projectId === request.projectId);
  if (!entry) throw new Error("Missing resolved root mod");
  return entry;
}

async function stageFabricPlan(serverPath: string, request: ModrinthInstallRequest,
  plan: Awaited<ReturnType<typeof resolveFabricPlan>>["plan"], entries: ModrinthInstallEntry[],
  transactionDir: string, changes: AddonChange[], previewOnly = false): Promise<void> {
  // Resolve the complete graph before downloading; publish only after JAR preflight.
  for (const node of plan) {
    if (node.action === "keep") continue;
    if (entries.some(e => e.projectId === node.projectId && e.projectType !== "mod")) throw new Error("Add-on type mismatch");
    const details = node.projectId === request.projectId ? null : await fetchModrinthProject(node.projectId);
    const item = node.projectId === request.projectId ? request : {
      ...request, projectId: node.projectId, title: details?.title ?? node.projectId,
      slug: details?.slug, iconUrl: details?.iconUrl, versionId: node.version.id
    };
    await installVersionWithDependencies(serverPath, item, { ...node.version, dependencies: [] }, entries, new Set(), transactionDir, changes, previewOnly);
  }
}

async function assertServerModProject(projectId: string): Promise<void> {
  const detail = await fetchModrinthProject(projectId);
  if (!supportsServer(detail.serverSide)) throw new Error("Server support is not confirmed for mod: " + detail.title);
}

async function installVersionWithDependencies(
  serverPath: string,
  request: ModrinthInstallRequest,
  version: ModrinthVersion,
  entries: ModrinthInstallEntry[],
  visited: Set<string>,
  transactionDir: string,
  changes: AddonChange[],
  previewOnly = false
): Promise<ModrinthInstallEntry> {
  if (request.loader === "velocity" && (request.projectType !== "plugin" || !version.loaders?.includes("velocity"))) throw new Error("Selected plugin version does not support Velocity");
  if (visited.has(request.projectId)) {
    const existing = entries.find((entry) => entry.projectId === request.projectId);
    if (existing) return existing;
    throw new Error(`Circular Modrinth dependency detected for ${request.projectId}`);
  }
  visited.add(request.projectId);
  if (request.projectType === "mod") await assertServerModProject(request.projectId);

  const requiredDependencies = (version.dependencies ?? []).filter(
    (dependency) => dependency.dependency_type === "required" && dependency.project_id
  );

  for (const dependency of requiredDependencies) {
    const dependencyProjectId = dependency.project_id!;
    if (request.projectType === "mod") await assertServerModProject(dependencyProjectId);
    const alreadyInstalled = entries.find((entry) => entry.projectId === dependencyProjectId);
    if (alreadyInstalled) {
      if (request.loader === "velocity" && alreadyInstalled.loader !== "velocity") throw new Error("Installed dependency is not a Velocity plugin: " + dependencyProjectId);
      if (alreadyInstalled.projectType !== request.projectType ||
          (dependency.version_id && alreadyInstalled.versionId !== dependency.version_id)) {
        throw new Error("Installed dependency has an incompatible version: " + dependencyProjectId);
      }
      const pending = changes.find(change => change.target === getSafeInstallPath(resolveSafeServerPath(serverPath, getInstallFolder(alreadyInstalled.projectType)), alreadyInstalled.fileName).filePath);
      if (!pending) {
        const installedFile = resolveSafeServerPath(serverPath, path.join(getInstallFolder(alreadyInstalled.projectType), alreadyInstalled.fileName));
        await assertRegularServerFile(installedFile);
        if (request.loader === "velocity") await assertVelocityPluginJar(installedFile);
      }
      continue;
    }

    const dependencyVersion = dependency.version_id
      ? await getVersionById(dependencyProjectId, dependency.version_id)
      : await getLatestVersion(dependencyProjectId, request.loader, request.gameVersion);
    const dependencyProject = await fetchModrinthProject(dependencyProjectId).catch(() => null);

    await installVersionWithDependencies(
      serverPath,
      {
        projectId: dependencyProjectId,
        projectType: request.projectType,
        loader: request.loader,
        gameVersion: request.gameVersion,
        versionId: dependency.version_id ?? undefined,
        title: dependencyProject?.title ?? dependencyProjectId,
        slug: dependencyProject?.slug,
        iconUrl: dependencyProject?.iconUrl,
      },
      dependencyVersion,
      entries,
      visited,
      transactionDir,
      changes
    );
  }

  const velocityFiles = request.loader === "velocity" ? version.files.filter(file => /(?:^|[-_.])velocity(?:[-_.]|$)/i.test(file.filename) && file.filename.toLowerCase().endsWith(".jar")) : [];
  if (velocityFiles.length > 1 && velocityFiles.filter(file => file.primary).length !== 1) throw new Error("Multiple Velocity JARs; select an unambiguous release");
  const file = velocityFiles.find(file => file.primary) ?? velocityFiles[0] ?? version.files.find((f) => f.primary) ?? version.files[0];
  if (!file) {
    throw new Error("No downloadable file available");
  }

  const installDir = resolveSafeServerPath(serverPath, getInstallFolder(request.projectType));
  if (!previewOnly) await ensureAddonDirectory(installDir);

  const existing = entries.find((e) => e.projectId === request.projectId);
  if (existing && existing.projectType !== request.projectType) throw new Error("Add-on type mismatch");
  const fileName = sanitizeDownloadFileName(file.filename);
  if (!fileName.toLowerCase().endsWith(".jar")) throw new Error("Add-on must be a JAR file");
  const target = { fileName, filePath: resolveSafeServerPath(serverPath, path.join(getInstallFolder(request.projectType), fileName)) };
  const staged = path.join(transactionDir, "download-" + changes.length);
  await downloadModrinthFile(file.url, staged, file.hashes, file.size);
  if (request.loader === "velocity") await assertVelocityPluginJar(staged);
  changes.push({
    previous: existing ? getSafeInstallPath(installDir, existing.fileName).filePath : undefined,
    target: target.filePath,
    staged,
  });

  const entry: ModrinthInstallEntry = {
    projectId: request.projectId,
    versionId: version.id,
    fileName: target.fileName,
    title: request.title ?? request.projectId,
    slug: request.slug,
    iconUrl: request.iconUrl,
    projectType: request.projectType,
    loader: request.loader,
    gameVersion: request.gameVersion,
    installedAt: new Date().toISOString(),
  };

  const existingIndex = entries.findIndex((e) => e.projectId === request.projectId);
  if (existingIndex >= 0) {
    entries[existingIndex] = entry;
  } else {
    entries.push(entry);
  }

  return entry;
}

export async function installModrinthProject(
  serverPath: string,
  request: ModrinthInstallRequest,
  runtime?: FabricRuntime
): Promise<ModrinthInstallResult> {
  const release = reserveMutation(serverPath);
  if (!release) return { success: false, error: "Another add-on operation is in progress" };
  let transactionDir: string | undefined;
  let preserve = false;
  try {
    if (request.projectType === "mod") await assertServerModProject(request.projectId);
    transactionDir = await createTransactionDir(serverPath);
    const version = request.versionId
      ? await getVersionById(request.projectId, request.versionId, request.loader, request.gameVersion)
      : await getLatestVersion(request.projectId, request.loader, request.gameVersion);
    const entries = await readManifest(serverPath);
    const changes: AddonChange[] = [];
    const entry = request.projectType === "mod" && request.loader === "fabric"
      ? await installFabricPlan(serverPath, request, version, entries, transactionDir, changes, runtime)
      : await installVersionWithDependencies(serverPath, request, version, entries, new Set(), transactionDir, changes);
    preserve = true;
    await commitAddonChanges(changes, transactionDir, () => writeManifest(serverPath, entries));
    preserve = false;

    return { success: true, entry };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    return { success: false, error: msg };
  } finally {
    await cleanupTransaction(transactionDir, preserve);
    release();
  }
}

export async function updateModrinthInstall(
  serverPath: string,
  request: ModrinthInstallRequest,
  runtime?: FabricRuntime
): Promise<ModrinthUpdateResult> {
  const release = reserveMutation(serverPath);
  if (!release) return { success: false, updated: false, error: "Another add-on operation is in progress" };
  let transactionDir: string | undefined;
  let preserve = false;
  try {
    transactionDir = await createTransactionDir(serverPath);
    const entries = await readManifest(serverPath);
    const existing = entries.find((e) => e.projectId === request.projectId);
    if (!existing) {
      return { success: false, updated: false, error: "Not installed" };
    }

    if (existing.projectType === "mod") await assertServerModProject(existing.projectId);
    const version = runtime && request.versionId
      ? await getVersionById(request.projectId, request.versionId)
      : await getLatestVersion(request.projectId, request.loader ?? existing.loader, request.gameVersion ?? existing.gameVersion);

    if (version.id === existing.versionId) {
      return { success: true, updated: false, entry: existing };
    }

    const changes: AddonChange[] = [];
    if (request.loader === "velocity" && existing.projectType !== "plugin") throw new Error("Add-on type mismatch");
    const effectiveRequest = { ...request, loader: request.loader ?? existing.loader, gameVersion: request.loader === "velocity" ? undefined : request.gameVersion ?? existing.gameVersion, projectType: existing.projectType, title: existing.title, slug: existing.slug, iconUrl: existing.iconUrl };
    const entry = effectiveRequest.projectType === "mod" && effectiveRequest.loader === "fabric"
      ? await installFabricPlan(serverPath, effectiveRequest, version, entries, transactionDir, changes, runtime)
      : await installVersionWithDependencies(serverPath, effectiveRequest, version, entries, new Set(), transactionDir, changes);
    preserve = true;
    await commitAddonChanges(changes, transactionDir, () => writeManifest(serverPath, entries));
    preserve = false;

    return { success: true, updated: true, entry };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    return { success: false, updated: false, error: msg };
  } finally {
    await cleanupTransaction(transactionDir, preserve);
    release();
  }
}

export async function removeModrinthInstall(
  serverPath: string,
  projectId: string
): Promise<{ success: boolean; error?: string }> {
  const release = reserveMutation(serverPath);
  if (!release) return { success: false, error: "Another add-on operation is in progress" };
  let transactionDir: string | undefined;
  let preserve = false;
  try {
    transactionDir = await createTransactionDir(serverPath);
    const entries = await readManifest(serverPath);
    const entry = entries.find((e) => e.projectId === projectId);
    if (!entry) return { success: true };

    const installDir = resolveSafeServerPath(serverPath, getInstallFolder(entry.projectType));
    await ensureAddonDirectory(installDir);
    const filePath = getSafeInstallPath(installDir, entry.fileName).filePath;
    const updated = entries.filter((e) => e.projectId !== projectId);
    preserve = true;
    await commitAddonChanges([{ previous: filePath }], transactionDir, () => writeManifest(serverPath, updated));
    preserve = false;

    return { success: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    return { success: false, error: msg };
  } finally {
    await cleanupTransaction(transactionDir, preserve);
    release();
  }
}
