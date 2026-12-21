import fs from "fs/promises";
import path from "path";
import type { ModrinthProjectType } from "@shared/types";
import { cardboardLoaders, supportsCardboardTarget } from "@shared/cardboard-policy";
import { CARDBOARD, FABRIC_API, ICOMMON } from "./cardboard-catalog";
import { readPluginDescriptors } from "./fabric-mod-compatibility";
import { assertRegularServerFile, resolveSafeServerPath } from "./safety";
import type { AddonChange } from "./addon-transaction";
import type { DependencyVersion } from "./modrinth-dependency-resolver";

export const isSystemProject = (project: string) => [CARDBOARD, FABRIC_API, ICOMMON].includes(project);
export type HybridContext = { systems: { projectId: string; versionId: string }[] };

export function knownConflict(version: DependencyVersion, context: HybridContext) {
  const match = version.dependencies?.find(d => d.dependency_type === "incompatible" && (
    (d.project_id === CARDBOARD && !d.version_id) ||
    context.systems.some(s => (d.project_id === s.projectId || !d.project_id && d.version_id === s.versionId) &&
      (!d.version_id || d.version_id === s.versionId))));
  if (match) return "Declared incompatible with " + (match.project_id === FABRIC_API ? "Fabric API" :
    match.project_id === ICOMMON ? "iCommon" : "Cardboard");
  return undefined;
}

const platformMark = /(?:^|[-_+.])(fabric|quilt|neo[ -]?forge|forge|paper|purpur|spigot|bukkit|velocity|bungee(?:cord)?|waterfall|sponge|folia)(?=[-_+.]|$)/ig;
export function selectHybridFile<F extends { filename: string; primary?: boolean }>(
  version: DependencyVersion & { files: F[] }, type: ModrinthProjectType
) {
  if (!supportsCardboardTarget(type, version.loaders)) return undefined;
  const files = version.files.filter(file => /\.jar$/i.test(file.filename) && !/-(?:dev|sources|javadoc)\.jar$/i.test(file.filename));
  const named: F[] = [], neutral: F[] = [];
  for (const file of files) {
    const tags = [...file.filename.matchAll(platformMark)].map(match => match[1].toLowerCase());
    if (!tags.length) neutral.push(file);
    else if (cardboardLoaders[type].some(tag => tags.includes(tag) && version.loaders.includes(tag))) named.push(file);
  }
  const eligible = named.length ? named : neutral;
  if (eligible.length === 1) return eligible[0];
  const primary = eligible.filter(file => file.primary);
  return primary.length === 1 ? primary[0] : undefined;
}

const yaml = require("js-yaml") as { FAILSAFE_SCHEMA: unknown; load: (raw: string, opts: { schema: unknown }) => unknown };
type Plugin = { name: string; provides: string[]; dependencies: string[] };
function names(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 256 || !value.every(item => typeof item === "string" && item.length <= 256)) {
    throw new Error("Invalid plugin dependencies");
  }
  return value;
}

async function descriptor(file: string, game: string): Promise<Plugin> {
  const stat = await assertRegularServerFile(file);
  if (stat.size > 128 * 1024 ** 2) throw new Error("Plugin JAR too large to verify");
  const descriptors = await readPluginDescriptors(file);
  const bytes = descriptors.get("paper-plugin.yml") ?? descriptors.get("plugin.yml");
  if (!bytes) throw new Error("This JAR has no Bukkit or Paper plugin descriptor");
  const raw = yaml.load(new TextDecoder("utf-8", { fatal: true }).decode(bytes), { schema: yaml.FAILSAFE_SCHEMA }) as Record<string, unknown>;
  if (!raw || typeof raw.name !== "string" || !raw.name.trim() || typeof raw.main !== "string" ||
      !/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(raw.main)) throw new Error("Invalid plugin descriptor");
  const api = raw["api-version"];
  if (api !== undefined && (typeof api !== "string" || !/^\d+\.\d+(?:\.\d+)?$/.test(api) ||
      api.localeCompare(game, "en", { numeric: true }) > 0)) throw new Error(raw.name + " requires unsupported API " + api);
  const deps = names(raw.depend);
  const paper = raw.dependencies as Record<string, Record<string, { required?: string }>> | undefined;
  if (descriptors.has("paper-plugin.yml")) {
    for (const group of [paper?.server, paper?.bootstrap]) {
      for (const [name, spec] of Object.entries(group ?? {})) if (spec?.required !== "false") deps.push(name);
    }
  }
  return { name: raw.name, provides: names(raw.provides), dependencies: deps };
}

/** Inspect the actual projected JARs, including manual plugins. Metadata on
 * Modrinth alone cannot distinguish a proxy JAR in a multi-platform release. */
export async function assertPluginSet(root: string, game: string, changes: AddonChange[]) {
  const dir = resolveSafeServerPath(root, "plugins");
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const removed = new Set(changes.map(c => c.previous));
  const files = entries.filter(e => /\.jar$/i.test(e.name)).map(e => resolveSafeServerPath(root, path.join("plugins", e.name)))
    .filter(file => !removed.has(file));
  for (const change of changes) if (change.staged) files.push(change.staged);
  if (files.length > 256) throw new Error("Too many plugins to verify");
  const provided = new Set<string>();
  const plugins: Plugin[] = [];
  for (const file of files) {
    const plugin = await descriptor(file, game);
    for (const name of new Set([plugin.name, ...plugin.provides])) {
      if (provided.has(name)) throw new Error("Conflicting plugin provider: " + name);
      provided.add(name);
    }
    plugins.push(plugin);
  }
  for (const plugin of plugins) for (const dependency of plugin.dependencies) {
    if (!provided.has(dependency)) throw new Error(plugin.name + " requires plugin " + dependency);
  }
}
