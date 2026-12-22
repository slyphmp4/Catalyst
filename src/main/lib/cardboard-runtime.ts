import fs from "fs/promises";
import path from "path";
import { createHash } from "crypto";
import type { CardboardInfo, ServerRecord } from "@shared/types";
import { assertRegularServerFile, resolveSafeServerPath } from "./safety";
import { assertNoPendingRestore, clearPendingRestore, markRestorePending } from "./restore-guard";
import { AddonRollbackError, commitAddonChanges, ensureAddonDirectory, type AddonChange } from "./addon-transaction";
import { readManifest } from "./modrinth-manifest";
import { cardboardCatalog, cardboardSource, componentConflict, modBuilds, CARDBOARD, FABRIC_API, ICOMMON, type Artifact } from "./cardboard-catalog";
import { downloadCardboardRelease, downloadModrinthFile } from "./modrinth-download";
import { fabricLoaderService } from "./fabric-loader-service";
import { fetchFabricLauncher } from "./fabric-loader-update";
import { assertFabricModCompatibility, fetchLoaderArtifact, inspectFabricJar, type FabricModMetadata } from "./fabric-mod-compatibility";
import { matchesFabricVersion } from "./fabric-version-predicate";

// Stable paths let a ZIP restore select the exact launcher, mods and metadata
// together. Neither the global server list nor a custom start script needs editing.
export const HYBRID_LAUNCHER = "fabric-server-launch.jar";
const manifest = ".catalyst/cardboard.json";
const previous = ".catalyst/cardboard-previous/";
const files = {
  launcher: HYBRID_LAUNCHER,
  loader: ".catalyst/cardboard-loader.jar",
  cardboard: "mods/catalyst-cardboard.jar",
  api: "mods/catalyst-fabric-api.jar",
  common: "mods/catalyst-icommon.jar",
} as const;
type Slot = keyof typeof files;
type State = {
  game: string; loader: string; installer: string; info: CardboardInfo;
  hashes: Partial<Record<Slot, string>>;
  systems: { projectId: string; versionId: string }[];
};
const slots = Object.keys(files) as Slot[];
const active = (state: State, key: Slot) => key !== "common" || !!state.info.common;
const saved = (name: string) => previous + path.basename(name);
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

export function assertCardboardEditable(file: string) {
  const relative = path.posix.normalize(file.replace(/\\/g, "/")).toLowerCase().replace(/\/+$/, "");
  if ([...Object.values(files), manifest, ".catalyst", "mods"].some(p => p === relative) ||
      relative.startsWith(".catalyst/")) throw new Error("System component managed by Cardboard settings");
}

export async function readCardboardState(root: string, game: string, backup = false): Promise<State> {
  const file = resolveSafeServerPath(root, backup ? saved(manifest) : manifest);
  const stat = await assertRegularServerFile(file);
  if (stat.size > 16384) throw new Error("Invalid Cardboard manifest size");
  const state = JSON.parse(await fs.readFile(file, "utf8")) as State;
  if (!state || state.game !== game || !cardboardSource(game) || state.info?.source !== cardboardSource(game) ||
      !state.info.version || !state.info.api || !state.loader || !state.installer ||
      !Array.isArray(state.systems) || !state.systems.some(s => s.projectId === FABRIC_API) ||
      state.systems.some(s => ![FABRIC_API, CARDBOARD, ICOMMON].includes(s.projectId) || !/^[A-Za-z0-9]+$/.test(s.versionId)) ||
      slots.some(key => active(state,key) && !/^[a-f0-9]{64}$/.test(state.hashes?.[key] ?? ""))) {
    throw new Error("Invalid or incompatible Cardboard installation");
  }
  return state;
}

export async function describeCardboard(server: ServerRecord): Promise<ServerRecord> {
  if (server.framework !== "Cardboard") return server;
  try {
    const state = await readCardboardState(server.serverPath, server.version);
    const old = await readCardboardState(server.serverPath, server.version, true).catch(() => undefined);
    return { ...server, fabricLoaderVersion: state.loader, fabricInstallerVersion: state.installer,
      cardboard: { ...state.info, common: state.info.common ?? (state.systems.some(s => s.versionId === "bundled") ? "Bundled" : undefined), rollback: old?.info.version } };
  } catch {
    // Keep an incomplete record visible for file recovery and backup restoration.
    return { ...server, cardboard: undefined, fabricLoaderVersion: undefined, fabricInstallerVersion: undefined };
  }
}

async function verifiedBytes(file: string, digest: string) {
  const stat = await assertRegularServerFile(file);
  if (stat.size > 128 * 1024 ** 2) throw new Error("Oversized Cardboard system file");
  const bytes = await fs.readFile(file);
  if (sha256(bytes) !== digest) throw new Error("Changed Cardboard system file: " + path.basename(file));
  return bytes;
}

export async function verifiedHybridLoader(root: string, game: string, loader: string) {
  const state = await readCardboardState(root, game);
  if (state.loader !== loader) throw new Error("Fabric Loader changed during compatibility check");
  return verifiedBytes(resolveSafeServerPath(root, files.loader), state.hashes.loader!);
}

export async function verifyCardboard(root: string, game: string, jar: string | undefined) {
  if (jar !== HYBRID_LAUNCHER) throw new Error("Unrecognized Cardboard launcher");
  const state = await readCardboardState(root, game);
  for (const key of slots) if (active(state, key)) {
    await verifiedBytes(resolveSafeServerPath(root, files[key]), state.hashes[key]!);
  }
  return state;
}

function permits(mod: FabricModMetadata, id: string, version: string) {
  return (!mod.depends[id] || matchesFabricVersion(version, mod.depends[id])) &&
    (!mod.breaks[id] || !matchesFabricVersion(version, mod.breaks[id]));
}

type CheckInstalled = (project: string, version?: string) => string | undefined;

async function stageRelease(stage: string, game: string, conflict: CheckInstalled) {
  const build = (await cardboardCatalog()).get(game);
  const source = cardboardSource(game);
  if (!source || !build) throw new Error("No compatible stable Cardboard build for Minecraft " + game);
  const systems: State["systems"] = [];
  async function download(key: Slot, artifact: Artifact, id: string) {
    const target = path.join(stage, key);
    if (artifact.projectId && artifact.versionId) {
      await downloadModrinthFile(artifact.url, target, { sha512: artifact.digest }, artifact.size);
      systems.push({ projectId: artifact.projectId, versionId: artifact.versionId });
    } else {
      await downloadCardboardRelease(artifact.url, target, artifact.digest, artifact.size);
    }
    const mods = await inspectFabricJar(target);
    if (mods[0]?.id !== id || !permits(mods[0], "minecraft", game)) throw new Error("Unexpected " + id + " artifact for " + game);
    return mods;
  }

  const mods = await download("cardboard", build.card, "cardboard");
  const card = mods[0];
  const release = build.card;
  const required = release.requires ?? [];
  function compatible(items: Artifact[], project: string, id: string) {
    let blocked: string | undefined;
    for (const item of items) {
      if (!permits(card, id, item.version)) continue;
      if (componentConflict(release, project, item.versionId)) continue;
      blocked = conflict(project, item.versionId);
      if (!blocked) return item;
    }
    throw new Error(blocked ?? "No stable " + id + " satisfies this Cardboard release");
  }
  const api = compatible(build.apis, FABRIC_API, "fabric-api");
  mods.push(...await download("api", api, "fabric-api"));
  const info: CardboardInfo = { source, version: build.card.version, api: api.version };
  const bundled = mods.some(mod => mod.id === "icommon" || mod.provides.includes("icommon"));
  if (!bundled && (card.depends.icommon || required.some(d => d.projectId === ICOMMON))) {
    const common = compatible((await modBuilds(ICOMMON)).get(game) ?? [], ICOMMON, "icommon");
    mods.push(...await download("common", common, "icommon"));
    info.common = common.version;
  }
  // A fork or embedded library satisfies unpinned references, never an exact Modrinth version.
  if (source === "fork") systems.push({ projectId: CARDBOARD, versionId: "fork" });
  if (bundled) systems.push({ projectId: ICOMMON, versionId: "bundled" });
  for (const dep of required) {
    if ((!dep.projectId && !dep.versionId) ||
        !systems.some(s => (!dep.projectId || s.projectId === dep.projectId) && (!dep.versionId || dep.versionId === s.versionId))) {
      throw new Error("Unresolved Cardboard dependency: " + (dep.projectId ?? dep.versionId));
    }
  }
  for (const system of systems) {
    const problem = componentConflict(release, system.projectId, system.versionId);
    if (problem) throw new Error("Cardboard · " + problem);
  }
  const loaders = await fabricLoaderService.list(game);
  const loader = loaders.versions.find(v => v.stable && mods.every(mod => permits(mod, "fabricloader", v.version)));
  if (loaders.stale || !loader) throw new Error("No verified stable Fabric Loader for this Cardboard release");
  const launcher = await fabricLoaderService.resolve(game, loader.version);
  await fs.writeFile(path.join(stage, "launcher"), await fetchFabricLauncher(launcher.url), { flag: "wx" });
  await fs.writeFile(path.join(stage, "loader"), await fetchLoaderArtifact(loader.version), { flag: "wx" });
  const state: State = { game, loader: loader.version, installer: launcher.installerVersion, info, systems, hashes: {} };
  for (const key of slots) if (active(state,key)) state.hashes[key] = sha256(await fs.readFile(path.join(stage, key)));
  return state;
}

export type CardboardAction = "create" | "update" | "rollback";
export async function applyCardboard(root: string, game: string, java: string, action: CardboardAction,
  checkState: () => Promise<void> = async () => {}) {
  await assertNoPendingRestore(root);
  for (const dir of ["mods", "plugins", ".catalyst"]) await ensureAddonDirectory(resolveSafeServerPath(root, dir));
  const old = action === "create" ? undefined : await verifyCardboard(root, game, HYBRID_LAUNCHER);
  const stage = await fs.mkdtemp(resolveSafeServerPath(root, ".catalyst/addon-transaction-"));
  let marker: string | undefined;
  try {
    const installed = old ? await readManifest(root) : [];
    const conflict: CheckInstalled = (project, version) => {
      const current = old?.systems.find(s => s.projectId === project)?.versionId;
      for (const entry of installed) {
        const problem = componentConflict(entry, project, version, current);
        if (problem) return (entry.title || entry.projectId) + " · " + problem;
      }
      return undefined;
    };
    const next = action === "rollback" ? await readCardboardState(root, game, true) : await stageRelease(stage, game, conflict);
    for (const project of [CARDBOARD, FABRIC_API, ICOMMON]) {
      const problem = conflict(project, next.systems.find(s => s.projectId === project)?.versionId);
      if (problem) throw new Error(problem);
    }
    if (action === "rollback") {
      for (const key of slots) if (active(next,key)) {
        const bytes = await verifiedBytes(resolveSafeServerPath(root, saved(files[key])), next.hashes[key]!);
        await fs.writeFile(path.join(stage, key), bytes, { flag: "wx" });
      }
    }
    const changes: AddonChange[] = slots.map(key => ({
      previous: old && active(old,key) ? resolveSafeServerPath(root, files[key]) : undefined,
      target: active(next,key) ? resolveSafeServerPath(root, files[key]) : undefined,
      staged: active(next,key) ? path.join(stage, key) : undefined,
    })).filter(item => item.previous || item.target);
    const projected = changes.filter(c => path.dirname(c.target ?? c.previous!) === resolveSafeServerPath(root, "mods"));
    const runtime = { minecraft: game, fabricloader: next.loader, java, includeLoaderLibraries: true };
    const loaderJar = await fs.readFile(path.join(stage, "loader"));
    const warnings = await assertFabricModCompatibility(root, runtime, projected, loaderJar);
    if (warnings.some(msg => msg.includes(" conflicts "))) throw new Error("Cardboard conflict: " + warnings.join(", "));
    // Fabric Meta can repackage the launcher with a fresh ZIP timestamp. A check for
    // updates must not rotate away the last working snapshot when versions are unchanged.
    if (old && old.loader === next.loader && old.installer === next.installer &&
        old.info.version === next.info.version && old.info.api === next.info.api && old.info.common === next.info.common &&
        old.systems.length === next.systems.length &&
        next.systems.every(s => old.systems.some(o => o.projectId === s.projectId && o.versionId === s.versionId)) &&
        slots.every(key => key === "launcher" || old.hashes[key] === next.hashes[key])) return false;
    const stateFile = resolveSafeServerPath(root, manifest);
    const staged = path.join(stage, "state");
    await fs.writeFile(staged, JSON.stringify(next), { flag: "wx" });
    changes.push({ previous: old && stateFile, target: stateFile, staged });
    if (old) {
      // Snapshot only managed files. Rollback uses local, hash-checked bytes even offline.
      await ensureAddonDirectory(resolveSafeServerPath(root, previous));
      const prior = await readCardboardState(root, game, true).catch(error => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      });
      for (const key of [...slots, "state"] as const) {
        const name = key === "state" ? manifest : files[key];
        const target = resolveSafeServerPath(root, saved(name));
        const exists = prior && (key === "state" || active(prior,key));
        const retain = key === "state" || active(old,key);
        if (!retain && !exists) continue;
        const copy = path.join(stage, "old-" + key);
        if (retain) await fs.copyFile(resolveSafeServerPath(root, name), copy, fs.constants.COPYFILE_EXCL);
        changes.push({ previous: exists ? target : undefined, target: retain ? target : undefined, staged: retain ? copy : undefined });
      }
      await verifyCardboard(root, game, HYBRID_LAUNCHER);
    }
    await checkState();
    marker = await markRestorePending(root, stage, stage);
    try {
      await commitAddonChanges(changes, stage, async () => {
        await verifyCardboard(root, game, HYBRID_LAUNCHER);
        await checkState();
        await clearPendingRestore(marker!);
        marker = undefined;
      });
    } catch (error) {
      if (!(error instanceof AddonRollbackError) && marker) {
        await clearPendingRestore(marker);
        marker = undefined;
      }
      throw error;
    }
    return true;
  } finally {
    if (!marker) await fs.rm(stage, { recursive: true, force: true }).catch(console.warn);
  }
}
