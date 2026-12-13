import fs from "fs/promises";
import path from "path";
import { createHash } from "crypto";
import { assertRegularServerFile, resolveSafeServerPath, sanitizeDownloadFileName } from "./safety";
import { assertNoPendingRestore, markRestorePending, clearPendingRestore } from "./restore-guard";

const MAX_LAUNCHER_BYTES = 32 * 1024 * 1024;
type Launcher = { url: string; jarFile: string };

export async function fetchFabricLauncher(url: string, fetcher: typeof fetch = fetch): Promise<Buffer> {
  const target = new URL(url);
  if (target.origin !== "https://meta.fabricmc.net" || !target.pathname.endsWith("/server/jar") || target.username || target.password) {
    throw new Error("Untrusted Fabric launcher URL");
  }
  const response = await fetcher(url, { signal: AbortSignal.timeout(60000), redirect: "error" });
  if (!response.ok || !response.body) throw new Error("Fabric launcher HTTP " + response.status);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_LAUNCHER_BYTES) throw new Error("Fabric launcher exceeds size limit");
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally { reader.releaseLock(); }
  const result = Buffer.concat(chunks, size);
  // Basic JAR format sanity check, not a signature or full archive verification.
  if (size < 22 || result.readUInt32LE(0) !== 0x04034b50) throw new Error("Invalid Fabric launcher JAR");
  return result;
}

async function exists(file: string): Promise<boolean> {
  try { await fs.lstat(file); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}

export async function assertNoUnverifiedMods(root: string): Promise<void> {
  const mods = resolveSafeServerPath(root, "mods");
  if (!(await exists(mods))) return;
  const stat = await fs.lstat(mods);
  if (!stat.isDirectory()) throw new Error("Invalid mods directory");
  // Until the dependency preflight lands, fail closed for any potentially active content.
  const entries = await fs.readdir(mods, { withFileTypes: true });
  if (entries.some(entry => !entry.isFile() || !entry.name.endsWith(".disabled"))) {
    throw new Error("Loader compatibility for installed mods has not been verified. Update blocked.");
  }
}

type Transaction = {
  root: string;
  oldJar: string;
  launcher: Launcher;
  oldScript: string;
  newScript: string;
  persist: () => Promise<void>;
  rollbackMetadata: () => Promise<void>;
  download?: (url: string) => Promise<Buffer>;
};

/** Publish only a new launcher and generated start script; retain the old launcher.
 * The existing recovery guard blocks startup if an interrupted operation needs inspection.
 */
export async function applyFabricLauncher(tx: Transaction): Promise<void> {
  const { root, launcher } = tx;
  await assertNoPendingRestore(root);
  const oldJar = resolveSafeServerPath(root, sanitizeDownloadFileName(tx.oldJar));
  await assertRegularServerFile(oldJar);
  const target = resolveSafeServerPath(root, sanitizeDownloadFileName(launcher.jarFile));
  if (target === oldJar) return;
  const bat = resolveSafeServerPath(root, "start.bat");
  const hadBat = await exists(bat);
  let oldBytes: Buffer | undefined;
  if (hadBat) {
    const stat = await assertRegularServerFile(bat);
    if (stat.size > 64 * 1024) throw new Error("Custom start.bat must be reviewed before updating");
    oldBytes = await fs.readFile(bat);
    if (!oldBytes.equals(Buffer.from(tx.oldScript))) throw new Error("Custom start.bat must be reviewed before updating");
  }
  const staging = await fs.mkdtemp(path.join(root, ".catalyst-fabric-update-"));
  const stagedJar = path.join(staging, "launcher.jar");
  const stagedBat = path.join(staging, "new-start.bat");
  const recoveryBat = path.join(staging, "previous-start.bat");
  let marker: string | undefined;
  let publishedJar = false;
  let publishedBat = false;
  let metadataAttempted = false;
  let keepRecovery = false;
  try {
    const bytes = await (tx.download ?? fetchFabricLauncher)(launcher.url);
    await fs.writeFile(stagedJar, bytes, { flag: "wx" });
    await fs.writeFile(stagedBat, tx.newScript, { flag: "wx" });
    if (oldBytes) await fs.writeFile(recoveryBat, oldBytes, { flag: "wx" });
    await fs.writeFile(path.join(staging, "recovery.json"), JSON.stringify({
      oldJar: tx.oldJar, newJar: launcher.jarFile, hadBat
    }), { flag: "wx" });
    await assertNoPendingRestore(root);
    // Recheck paths and old script immediately before publication.
    resolveSafeServerPath(root, launcher.jarFile);
    resolveSafeServerPath(root, "start.bat");
    if (hadBat) {
      await assertRegularServerFile(bat);
      if (!(await fs.readFile(bat)).equals(oldBytes!)) throw new Error("start.bat changed during update");
    } else if (await exists(bat)) throw new Error("start.bat appeared during update");
    const reuse = await exists(target);
    if (reuse) {
      const stat = await assertRegularServerFile(target);
      if (stat.size !== bytes.length || !createHash("sha256").update(await fs.readFile(target)).digest().equals(createHash("sha256").update(bytes).digest())) {
        throw new Error("Existing launcher differs from the official download; refusing to overwrite");
      }
    }
    marker = await markRestorePending(root, staging, staging);
    if (!reuse) {
      await fs.copyFile(stagedJar, target, fs.constants.COPYFILE_EXCL);
      publishedJar = true;
    }
    await fs.rename(stagedBat, bat);
    publishedBat = true;
    metadataAttempted = true;
    await tx.persist();
    await clearPendingRestore(marker);
    marker = undefined;
  } catch (error) {
    if (marker) {
      try {
        if (metadataAttempted) await tx.rollbackMetadata();
        if (publishedBat) {
          if (hadBat) await fs.rename(recoveryBat, bat);
          else await fs.unlink(bat);
        }
        if (publishedJar) await fs.unlink(target);
        await clearPendingRestore(marker);
        marker = undefined;
      } catch {
        keepRecovery = true;
        throw new Error("Fabric update rollback incomplete; startup blocked. Recovery data: " + staging, { cause: error });
      }
    }
    throw error;
  } finally {
    if (!keepRecovery && !marker) await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
  }
}
