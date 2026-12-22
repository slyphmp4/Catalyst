import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import type { ModrinthInstallEntry as Entry } from "@shared/types";
import type { Constraints } from "./modrinth-dependency-resolver";
import { resolveSafeServerPath, sanitizeDownloadFileName, assertRegularServerFile } from "./safety";
import { ensureAddonDirectory } from "./addon-transaction";

export const META_DIR_NAME = ".catalyst";
const MANIFEST_NAME = "modrinth.json";

export type ModrinthInstallEntry = Entry & Constraints;

function validReferences(refs: Constraints["requires"]) {
  const valid = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9]{1,64}$/.test(value);
  return refs === undefined || (Array.isArray(refs) && refs.length <= 1024 && refs.every(ref =>
    ref && (ref.projectId || ref.versionId) && (ref.projectId == null || valid(ref.projectId)) &&
    (ref.versionId == null || valid(ref.versionId))));
}

function getManifestPath(serverPath: string): string {
  return resolveSafeServerPath(serverPath, path.join(META_DIR_NAME, MANIFEST_NAME));
}

export async function readManifest(serverPath: string): Promise<ModrinthInstallEntry[]> {
  const manifestPath = getManifestPath(serverPath);
  try {
    const info = await assertRegularServerFile(manifestPath);
    if (info.size > 8 * 1024 * 1024) throw new Error("Modrinth manifest exceeds size limit");
    const content = await fs.readFile(manifestPath, "utf-8");
    const entries = JSON.parse(content) as ModrinthInstallEntry[];
    if (!Array.isArray(entries) || entries.some(entry => !entry || typeof entry.projectId !== "string" || !entry.projectId ||
        typeof entry.versionId !== "string" || !entry.versionId ||
        !validReferences(entry.requires) || !validReferences(entry.incompatible) ||
        typeof entry.fileName !== "string" || !entry.fileName.toLowerCase().endsWith(".jar") || !["mod", "plugin"].includes(entry.projectType))) {
      throw new Error("Invalid Modrinth manifest");
    }
    const ids = new Set<string>();
    const filenames = new Set<string>();
    for (const entry of entries) {
      const file = sanitizeDownloadFileName(entry.fileName);
      const key = entry.projectType + "/" + (process.platform === "win32" || process.platform === "darwin" ? file.toLowerCase() : file);
      const identity = entry.projectType + "/" + entry.projectId;
      if (ids.has(identity) || filenames.has(key)) throw new Error("Conflicting Modrinth manifest entries");
      ids.add(identity);
      filenames.add(key);
    }
    return entries;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export async function writeManifest(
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
