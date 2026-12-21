import fs from "fs/promises";
import path from "path";
import { renameWithoutOverwrite } from "./safety";

export class AddonRollbackError extends Error {}

export type AddonChange = {
  previous?: string;
  target?: string;
  staged?: string;
};

async function regularFile(file: string): Promise<boolean> {
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1) throw new Error("Not a regular file: " + file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export async function ensureAddonDirectory(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
  const stat = await fs.lstat(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Unsafe directory: " + dir);
}

const key = (file: string) => {
  const resolved = path.resolve(file);
  return process.platform === "win32" || process.platform === "darwin" ? resolved.toLowerCase() : resolved;
};

/** Apply staged changes only after every download succeeds; retain old files until metadata commits. */
export async function commitAddonChanges(
  changes: AddonChange[],
  recoveryDir: string,
  commitMetadata: () => Promise<void>
): Promise<void> {
  const previous = new Set<string>();
  const targets = new Set<string>();
  for (const change of changes) {
    if (change.previous) {
      const id = key(change.previous);
      if (previous.has(id)) throw new Error("Conflicting existing add-on paths");
      previous.add(id);
      await regularFile(change.previous);
    }
    if (change.target) {
      if (!change.staged || !await regularFile(change.staged)) throw new Error("Missing staged download");
      const id = key(change.target);
      if (targets.has(id)) throw new Error("Conflicting add-on filenames");
      targets.add(id);
      const exists = await regularFile(change.target);
      if (exists && (!change.previous || key(change.previous) !== id)) {
        throw new Error("Destination already exists: " + change.target);
      }
    }
  }

  // Keep the original-name mapping beside the recovery files for manual recovery.
  await fs.writeFile(path.join(recoveryDir, "recovery.json"),
    JSON.stringify(changes.map((change, index) => ({
      ...change, backup: change.previous ? path.join(recoveryDir, "previous-" + index) : undefined
    })), null, 2), { flag: "wx" });

  const saved: Array<{ original: string; backup: string }> = [];
  const installed: string[] = [];
  try {
    for (const [index, change] of changes.entries()) {
      if (change.previous && await regularFile(change.previous)) {
        const backup = path.join(recoveryDir, "previous-" + index);
        await renameWithoutOverwrite(change.previous, backup);
        saved.push({ original: change.previous, backup });
      }
    }
    for (const change of changes) {
      if (change.target && change.staged) {
        await fs.copyFile(change.staged, change.target, fs.constants.COPYFILE_EXCL);
        installed.push(change.target);
      }
    }
    await commitMetadata();
  } catch (error) {
    let rollbackFailed = false;
    for (const file of installed.reverse()) {
      try { await fs.unlink(file); } catch { rollbackFailed = true; }
    }
    for (const { original, backup } of saved.reverse()) {
      try { await fs.copyFile(backup, original, fs.constants.COPYFILE_EXCL); }
      catch { rollbackFailed = true; }
    }
    if (rollbackFailed) {
      throw new AddonRollbackError("Add-on rollback incomplete; recovery files retained at " + recoveryDir + ": " + (error instanceof Error ? error.message : String(error)));
    }
    throw error;
  }
}
