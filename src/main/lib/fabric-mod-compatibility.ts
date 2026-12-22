import fs from "fs/promises";
import path from "path";
import { EventEmitter } from "events";
import type { Readable } from "stream";
import { createHash } from "crypto";
import { assertRegularServerFile, resolveSafeServerPath } from "./safety";
import { matchesFabricVersion } from "./fabric-version-predicate";

type Entry = { fileName: string; uncompressedSize: number; crc32: number; generalPurposeBitFlag: number; externalFileAttributes: number };
type Zip = EventEmitter & { entryCount: number; readEntry(): void; close(): void; openReadStream(entry: Entry, cb: (error: Error | null, stream: Readable) => void): void };
type Options = { lazyEntries: boolean; autoClose: boolean; validateEntrySizes: boolean; strictFileNames: boolean };
const yauzl = require("yauzl") as {
  open(file: string, opts: Options, cb: (error: Error | null, zip: Zip) => void): void;
  fromBuffer(file: Buffer, opts: Options, cb: (error: Error | null, zip: Zip) => void): void;
};
const crc = require("buffer-crc32") as { unsigned(buffer: Buffer, previous?: number): number };
const options = { lazyEntries: true, autoClose: false, validateEntrySizes: true, strictFileNames: true };
const MAX_METADATA = 256 * 1024;
const MAX_NESTED = 32 * 1024 * 1024;
const MAX_TOTAL = 256 * 1024 * 1024;
const MOD_ID = /^[a-z][a-z0-9_-]{1,63}$/;
type Predicates = Record<string, string | string[]>;
export type FabricModMetadata = {
  id: string; version: string; environment: "*" | "client" | "server"; provides: string[];
  depends: Predicates; breaks: Predicates; conflicts: Predicates; recommends: Predicates; jars: string[];
};
type Candidate = { metadata: FabricModMetadata; origin: string; digest?: string };
type Budget = { bytes: number; jars: number; entries: number };

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid fabric.mod.json object");
  return value as Record<string, unknown>;
}
function modId(value: unknown): string {
  if (typeof value !== "string" || !MOD_ID.test(value)) throw new Error("Invalid Fabric mod ID");
  return value;
}
function predicates(value: unknown): Predicates {
  const result: Predicates = Object.create(null);
  if (value === undefined) return result;
  const fields = Object.entries(object(value));
  if (fields.length > 256) throw new Error("Too many Fabric dependency declarations");
  for (const [id, range] of fields) {
    modId(id);
    const list = Array.isArray(range) ? range : [range];
    if (!list.length || list.length > 64 || list.some(x => typeof x !== "string" || !x.trim() || x.length > 512)) throw new Error("Invalid Fabric dependency range");
    result[id] = range as string | string[];
  }
  return result;
}
export function parseFabricMetadata(raw: unknown): FabricModMetadata {
  const value = object(raw);
  if (value.schemaVersion !== 1) throw new Error("Unsupported fabric.mod.json schema");
  if (typeof value.version !== "string" || !value.version.trim() || value.version.length > 256) throw new Error("Invalid Fabric mod version");
  const environment = value.environment ?? "*";
  if (environment !== "*" && environment !== "client" && environment !== "server") throw new Error("Invalid Fabric environment");
  const provides = value.provides ?? [];
  const jars = value.jars ?? [];
  if (!Array.isArray(provides) || provides.length > 128 || !Array.isArray(jars) || jars.length > 128) throw new Error("Invalid Fabric metadata list");
  const nested = jars.map(raw => {
    const file = object(raw).file;
    if (typeof file !== "string" || file.length > 512 || !file.endsWith(".jar") ||
        !file.split("/").every(p => p && p !== "." && p !== ".." && !/[\\:\x00-\x1f]/.test(p))) throw new Error("Unsafe nested Fabric JAR path");
    return file;
  });
  if (new Set(nested).size !== nested.length) throw new Error("Duplicate nested Fabric JAR path");
  return { id: modId(value.id), version: value.version, environment, provides: provides.map(modId),
    depends: predicates(value.depends), breaks: predicates(value.breaks), conflicts: predicates(value.conflicts),
    recommends: predicates(value.recommends), jars: nested };
}
function open(source: string | Buffer): Promise<Zip> {
  return new Promise((resolve, reject) => {
    const cb = (error: Error | null, zip: Zip) => error ? reject(error) : resolve(zip);
    if (typeof source === "string") yauzl.open(source, options, cb);
    else yauzl.fromBuffer(source, options, cb);
  });
}
function next(zip: Zip): Promise<Entry | null> {
  return new Promise((resolve, reject) => {
    const cleanup = () => { zip.off("entry", entry); zip.off("end", end); zip.off("error", error); };
    const entry = (e: Entry) => { cleanup(); resolve(e); };
    const end = () => { cleanup(); resolve(null); };
    const error = (e: Error) => { cleanup(); reject(e); };
    zip.once("entry", entry); zip.once("end", end); zip.once("error", error);
    try { zip.readEntry(); } catch (e) { cleanup(); reject(e); }
  });
}
async function scan(source: string | Buffer, wanted: Map<string, number>, budget: Budget): Promise<Map<string, Buffer>> {
  const zip = await open(source);
  const result = new Map<string, Buffer>();
  let failure: Error | undefined;
  let active: Readable | undefined;
  zip.on("error", (e: Error) => { failure = e; active?.destroy(e); });
  try {
    if (!Number.isSafeInteger(zip.entryCount) || zip.entryCount > 100000 || (budget.entries += zip.entryCount) > 1000000) throw new Error("Fabric JAR entry limit exceeded");
    while (true) {
      if (failure) throw failure;
      const entry = await next(zip);
      if (!entry) break;
      const limit = wanted.get(entry.fileName);
      if (limit === undefined) continue;
      if (result.has(entry.fileName)) throw new Error("Duplicate Fabric JAR entry: " + entry.fileName);
      const unixType = (entry.externalFileAttributes >>> 16) & 0xf000;
      if ((unixType && unixType !== 0x8000) || entry.generalPurposeBitFlag & 1 ||
          !Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0 || entry.uncompressedSize > limit ||
          (budget.bytes += entry.uncompressedSize) > MAX_TOTAL) throw new Error("Unsafe or oversized Fabric JAR entry");
      active = await new Promise<Readable>((resolve, reject) => zip.openReadStream(entry, (err, stream) => err ? reject(err) : resolve(stream)));
      let size = 0, checksum = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of active) {
        const bytes = Buffer.from(chunk);
        size += bytes.length;
        if (size > limit || size > entry.uncompressedSize) throw new Error("Fabric JAR size mismatch");
        checksum = crc.unsigned(bytes, checksum);
        chunks.push(bytes);
      }
      active = undefined;
      if (size !== entry.uncompressedSize || checksum !== (entry.crc32 >>> 0)) throw new Error("Fabric JAR CRC or size mismatch");
      result.set(entry.fileName, Buffer.concat(chunks, size));
    }
    if (failure) throw failure;
    return result;
  } finally { active?.destroy(); zip.close(); }
}
async function inspect(source: string | Buffer, origin: string, budget: Budget, depth = 0): Promise<Candidate[]> {
  if (depth > 8 || ++budget.jars > 512) throw new Error("Fabric nested JAR limit exceeded");
  const raw = (await scan(source, new Map([["fabric.mod.json", MAX_METADATA]]), budget)).get("fabric.mod.json");
  if (!raw) throw new Error("Missing fabric.mod.json in " + origin);
  const metadata = parseFabricMetadata(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)));
  if (metadata.environment === "client") return [];
  const result: Candidate[] = [{ metadata, origin, digest: Buffer.isBuffer(source) ? createHash("sha256").update(source).digest("hex") : undefined }];
  if (metadata.jars.length) {
    const nested = await scan(source, new Map(metadata.jars.map(name => [name, MAX_NESTED])), budget);
    for (const name of metadata.jars) {
      const bytes = nested.get(name);
      if (!bytes) throw new Error("Missing nested Fabric JAR: " + name);
      result.push(...await inspect(bytes, origin + "!/" + name, budget, depth + 1));
    }
  }
  return result;
}
export async function inspectFabricJar(file: string) {
  const stat = await assertRegularServerFile(file);
  if (stat.size > 128 * 1024 ** 2) throw new Error("System component exceeds size limit");
  return (await inspect(file, path.basename(file), { bytes: 0, jars: 0, entries: 0 })).map(item => item.metadata);
}

export async function readPluginDescriptors(file: string) {
  return scan(file, new Map([["plugin.yml", MAX_METADATA], ["paper-plugin.yml", MAX_METADATA]]),
    { bytes: 0, jars: 0, entries: 0 });
}

export function verifyFabricGraph(candidates: Candidate[], runtime: { minecraft: string; fabricloader: string; java?: string }): string[] {
  const providers = new Map<string, { version: string; candidate?: Candidate }>();
  for (const [id, value] of Object.entries({ minecraft: runtime.minecraft, fabricloader: runtime.fabricloader, java: runtime.java })) if (value) providers.set(id, { version: value });
  const selected: Candidate[] = [];
  for (const candidate of candidates) {
    const mod = candidate.metadata;
    if (mod.environment === "client") continue;
    const existing = providers.get(mod.id);
    // Duplicate nested libraries can be reused only when their full bytes match.
    if (existing?.candidate?.digest && existing.candidate.digest === candidate.digest && existing.candidate.metadata.id === mod.id) continue;
    for (const id of new Set([mod.id, ...mod.provides])) {
      if (providers.has(id)) throw new Error("Ambiguous Fabric mod/provider: " + id);
      providers.set(id, { version: mod.version, candidate });
    }
    selected.push(candidate);
  }
  const warnings: string[] = [];
  for (const { metadata: mod } of selected) {
    for (const [kind, declarations] of [["depends", mod.depends], ["breaks", mod.breaks], ["conflicts", mod.conflicts], ["recommends", mod.recommends]] as const) {
      for (const [id, range] of Object.entries(declarations)) {
        const provider = providers.get(id);
        if (!provider && id === "java" && runtime.java === undefined) throw new Error("Cannot verify custom Java runtime");
        const match = !!provider && matchesFabricVersion(provider.version, range);
        const description = mod.id + " " + kind + " " + id + " " + JSON.stringify(range);
        if ((kind === "depends" && !match) || (kind === "breaks" && match)) throw new Error("Fabric compatibility check failed: " + description);
        if ((kind === "recommends" && !match) || (kind === "conflicts" && match)) warnings.push(description);
      }
    }
  }
  return warnings;
}
export type FabricRuntime = { minecraft: string; fabricloader: string; java?: string; includeLoaderLibraries?: boolean };
const loaderArtifacts = new Map<string, Buffer>();
export async function fetchLoaderArtifact(version: string): Promise<Buffer> {
  if (!/^\d+(?:\.\d+){1,3}(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version) || version.length > 64) throw new Error("Invalid Fabric Loader version");
  const cached = loaderArtifacts.get(version);
  if (cached) return cached;
  const encoded = encodeURIComponent(version);
  const url = "https://maven.fabricmc.net/net/fabricmc/fabric-loader/" + encoded + "/fabric-loader-" + encoded + ".jar";
  const response = await fetch(url, { signal: AbortSignal.timeout(30000), redirect: "error" });
  if (!response.ok || !response.body) throw new Error("Could not verify bundled Fabric libraries: HTTP " + response.status);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 16 * 1024 * 1024) throw new Error("Fabric Loader artifact exceeds size limit");
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally { reader.releaseLock(); }
  const bytes = Buffer.concat(chunks, size);
  loaderArtifacts.set(version, bytes);
  while (loaderArtifacts.size > 4) loaderArtifacts.delete(loaderArtifacts.keys().next().value!);
  return bytes;
}

/** Inspect the official Loader artifact, including its declared nested mods (e.g. MixinExtras).
 * Never assume a library version solely because the Loader version looks recent.
 */
export async function inspectLoaderLibraries(artifact: Buffer, version: string): Promise<Candidate[]> {
  const candidates = await inspect(artifact, "Fabric Loader " + version, { bytes: 0, jars: 0, entries: 0 });
  if (candidates[0]?.metadata.id !== "fabricloader" || candidates[0].metadata.version !== version) throw new Error("Unexpected Fabric Loader artifact metadata");
  return candidates.slice(1);
}
type ProjectedChange = { previous?: string; target?: string; staged?: string };
export async function assertFabricModCompatibility(root: string, runtime: FabricRuntime, changes: ProjectedChange[] = [], loaderArtifact?: Buffer): Promise<string[]> {
  const mods = resolveSafeServerPath(root, "mods");
  const override = resolveSafeServerPath(root, "config/fabric_loader_dependencies.json");
  try { await fs.lstat(override); throw new Error("Fabric dependency overrides require manual review"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  let entries;
  try { entries = await fs.readdir(mods, { withFileTypes: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") entries = []; else throw error; }
  if (entries.length + changes.length > 512) throw new Error("Too many files in Fabric mods directory");
  const candidates: Candidate[] = [];
  const budget: Budget = { bytes: 0, jars: 0, entries: 0 };
  const normalize = (file: string) => {
    const absolute = path.resolve(file);
    return process.platform === "win32" || process.platform === "darwin" ? absolute.toLowerCase() : absolute;
  };
  const removed = new Set<string>();
  const targets = new Set<string>();
  for (const change of changes) {
    for (const file of [change.previous, change.target]) {
      if (file && (normalize(path.dirname(file)) !== normalize(mods) || !file.endsWith(".jar"))) throw new Error("Invalid projected Fabric mod path");
    }
    if (change.previous) {
      const file = resolveSafeServerPath(root, path.join("mods", path.basename(change.previous)));
      await assertRegularServerFile(file);
      if (removed.has(normalize(file))) throw new Error("Duplicate projected removal");
      removed.add(normalize(file));
    }
    if (change.target) {
      const file = resolveSafeServerPath(root, path.join("mods", path.basename(change.target)));
      if (!change.staged || targets.has(normalize(file))) throw new Error("Duplicate or missing projected mod");
      targets.add(normalize(file));
    }
  }
  for (const entry of entries) {
    if (!entry.isFile()) throw new Error("Unverified entry in mods directory: " + entry.name);
    if (entry.name.endsWith(".disabled")) continue;
    if (!entry.name.endsWith(".jar")) throw new Error("Unverified entry in mods directory: " + entry.name);
    const file = resolveSafeServerPath(root, path.join("mods", entry.name));
    if (removed.has(normalize(file))) continue;
    if (targets.has(normalize(file))) throw new Error("Projected mod would overwrite an existing file: " + entry.name);
    const stat = await assertRegularServerFile(file);
    if (stat.size > 512 * 1024 * 1024) throw new Error("Fabric mod JAR exceeds size limit");
    candidates.push(...await inspect(file, entry.name, budget));
  }
  for (const change of changes) {
    if (!change.target || !change.staged) continue;
    // Staged files must be regular files inside the server's transaction directory.
    const relative = path.relative(root, change.staged);
    const segments = relative.split(path.sep);
    if (segments.length !== 3 || segments[0] !== ".catalyst" || !segments[1].startsWith("addon-transaction-")) throw new Error("Invalid Fabric staging path");
    const file = resolveSafeServerPath(root, relative);
    const stat = await assertRegularServerFile(file);
    if (stat.size > 512 * 1024 * 1024) throw new Error("Fabric mod JAR exceeds size limit");
    const inspected = await inspect(file, path.basename(change.target), budget);
    if (!inspected.length) throw new Error("Selected mod is client-only: " + path.basename(change.target));
    candidates.push(...inspected);
  }
  if (runtime.includeLoaderLibraries && candidates.length) {
    candidates.unshift(...await inspectLoaderLibraries(loaderArtifact ?? await fetchLoaderArtifact(runtime.fabricloader), runtime.fabricloader));
  }
  return verifyFabricGraph(candidates, runtime);
}
