export type DependencyReference = {
  project_id?: string | null;
  version_id?: string | null;
  dependency_type: "required" | "optional" | "incompatible" | "embedded";
};
type Reference = { projectId?: string | null; versionId?: string | null };
export type Constraints = { requires?: Reference[]; incompatible?: Reference[] };

// Keep exact requirements and exclusions locally so offline rollback can
// check both catalogs without relying on the availability of Modrinth.
export function constraintsOf(dependencies: DependencyReference[] = []): Constraints {
  const constraints: Constraints = {};
  for (const dep of dependencies) {
    if (dep.dependency_type !== "required" && dep.dependency_type !== "incompatible") continue;
    const key = dep.dependency_type === "required" ? "requires" : "incompatible";
    const refs: Reference[] = constraints[key] ?? [];
    refs.push({ projectId: dep.project_id, versionId: dep.version_id });
    constraints[key] = refs;
  }
  return constraints;
}

export type DependencyVersion = {
  id: string;
  project_id?: string;
  loaders: string[];
  game_versions: string[];
  version_type: "release" | "beta" | "alpha";
  dependencies?: DependencyReference[];
};
export type InstalledDependency = { projectId: string; versionId: string };
export type PlannedDependency<V extends DependencyVersion> = { projectId: string; version: V; action: "install" | "replace" | "keep" };
type Source<V extends DependencyVersion> = {
  loaders?: readonly string[];
  systems?: { projectId: string; versionId: string }[];
  list: (projectId: string) => Promise<V[]>;
  exact: (versionId: string) => Promise<V>;
  serverAllowed: (projectId: string) => Promise<boolean>;
};

const ID = /^[A-Za-z0-9]{1,64}$/;
function checkId(value: unknown): asserts value is string {
  if (typeof value !== "string" || !ID.test(value)) throw new Error("Invalid Modrinth identifier");
}

/** Resolve before any download. Existing dependencies are never silently upgraded.
 * The deterministic stable-first strategy deliberately reports incompatible constraints
 * instead of attempting an unbounded global backtracking search.
 */
export async function planFabricDependencies<V extends DependencyVersion>(
  root: { projectId: string; version: V },
  installed: InstalledDependency[],
  game: string,
  source: Source<V>
): Promise<PlannedDependency<V>[]> {
  const supports = (v: V) => Array.isArray(v.loaders) && (source.loaders ?? ["fabric"]).some(loader => v.loaders.includes(loader));
  const system = (project: string) => source.systems?.find(s => s.projectId === project);
  if (system(root.projectId)) throw new Error("System component managed by Cardboard settings");
  const maxNodes = 128;
  const maxEdges = 1024;
  if (installed.length > maxNodes) throw new Error("Too many installed mods to verify");
  const existing = new Map(installed.map(item => [item.projectId, item.versionId]));
  if (existing.size !== installed.length) throw new Error("Duplicate installed Modrinth project");
  const selected = new Map<string, V>();
  const done = new Set<string>();
  const visiting = new Set<string>();
  const plan: PlannedDependency<V>[] = [];
  const exactCache = new Map<string, V>();
  let edges = 0;
  async function exact(id: string): Promise<V> {
    checkId(id);
    const cached = exactCache.get(id);
    if (cached) return cached;
    if (exactCache.size >= maxEdges) throw new Error("Dependency lookup limit exceeded");
    const v = await source.exact(id);
    if (v.id !== id) throw new Error("Mismatched Modrinth version metadata");
    checkId(v.project_id);
    exactCache.set(id, v);
    return v;
  }
  function compatible(v: V, project: string) {
    checkId(project); checkId(v.id);
    if (v.project_id !== project || !supports(v) ||
        !Array.isArray(v.game_versions) || !v.game_versions.includes(game)) {
      throw new Error("Incompatible Fabric/Minecraft version for " + project);
    }
    if (v.dependencies !== undefined && !Array.isArray(v.dependencies)) throw new Error("Invalid dependency metadata");
  }
  async function identify(dep: DependencyReference): Promise<{ project: string; version?: string }> {
    if (!dep || typeof dep !== "object") throw new Error("Invalid dependency metadata");
    if (dep.project_id != null) checkId(dep.project_id);
    if (dep.version_id != null) {
      const v = await exact(dep.version_id);
      if (dep.project_id && dep.project_id !== v.project_id) throw new Error("Dependency project/version mismatch");
      return { project: v.project_id!, version: v.id };
    }
    if (!dep.project_id) throw new Error("Unresolvable Modrinth dependency");
    return { project: dep.project_id };
  }
  async function choose(project: string, version?: string): Promise<V> {
    const current = selected.get(project);
    if (current) {
      if (version && current.id !== version) throw new Error("Conflicting dependency versions for " + project);
      return current;
    }
    const installedVersion = existing.get(project);
    if (installedVersion) {
      if (version && installedVersion !== version) throw new Error("Installed dependency has an incompatible version: " + project);
      return exact(installedVersion);
    }
    if (version) return exact(version);
    const candidates = (await source.list(project)).filter(v =>
      v.project_id === project && supports(v) &&
      Array.isArray(v.game_versions) && v.game_versions.includes(game));
    const candidate = candidates.find(v => v.version_type === "release") ?? candidates[0];
    if (!candidate) throw new Error("No compatible required dependency: " + project);
    return candidate;
  }
  async function visit(project: string, v: V, depth: number): Promise<void> {
    if (depth > 32 || selected.size >= maxNodes && !selected.has(project)) throw new Error("Dependency graph limit exceeded");
    compatible(v, project);
    const current = selected.get(project);
    if (current && current.id !== v.id) throw new Error("Conflicting dependency versions for " + project);
    if (visiting.has(project)) throw new Error("Circular Modrinth dependency: " + project);
    if (done.has(project)) return;
    if (!await source.serverAllowed(project)) throw new Error("Mod does not support servers: " + project);
    selected.set(project, v);
    visiting.add(project);
    for (const dep of v.dependencies ?? []) {
      if (++edges > maxEdges) throw new Error("Dependency graph limit exceeded");
      if (!dep || !["required", "optional", "incompatible", "embedded"].includes(dep.dependency_type)) throw new Error("Invalid dependency type");
      if (dep.dependency_type !== "required") continue;
      const ref = await identify(dep);
      const managed = system(ref.project);
      if (managed) {
        if (ref.version && ref.version !== managed.versionId) throw new Error("Incompatible system dependency: " + ref.project);
        continue;
      }
      await visit(ref.project, await choose(ref.project, ref.version), depth + 1);
    }
    visiting.delete(project);
    done.add(project);
    const old = existing.get(project);
    plan.push({ projectId: project, version: v, action: old === v.id ? "keep" : old ? "replace" : "install" });
  }
  await visit(root.projectId, root.version, 0);
  // Inspect the rest of the installed graph, including reverse requirements and conflicts.
  for (const item of installed) {
    if (selected.has(item.projectId)) continue;
    const v = await exact(item.versionId);
    compatible(v, item.projectId);
    if (selected.size >= maxNodes) throw new Error("Dependency graph limit exceeded");
    selected.set(item.projectId, v);
  }
  for (const [project, v] of selected) {
    for (const dep of v.dependencies ?? []) {
      if (++edges > maxEdges * 2) throw new Error("Dependency graph limit exceeded");
      if (!dep || !["required", "optional", "incompatible", "embedded"].includes(dep.dependency_type)) throw new Error("Invalid dependency type");
      if (dep.dependency_type !== "required" && dep.dependency_type !== "incompatible") continue;
      const ref = await identify(dep);
      const other = selected.get(ref.project);
      const managed = system(ref.project);
      const matches = managed ? !ref.version || ref.version === managed.versionId : !!other && (!ref.version || other.id === ref.version);
      if (dep.dependency_type === "required" && !matches) throw new Error("Unsatisfied dependency of " + project + ": " + ref.project);
      if (dep.dependency_type === "incompatible" && matches) throw new Error("Incompatible mods: " + project + " and " + ref.project);
    }
  }
  return plan;
}
