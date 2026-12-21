import fs from "fs/promises";
import crypto from "crypto";
import { Readable, Transform } from "stream";
import { pipeline } from "stream/promises";

export async function downloadModrinthFile(
  url: string,
  filePath: string,
  hashes?: { sha1?: string; sha512?: string },
  expectedSize?: number
): Promise<void> {
  return downloadVerifiedFile(url, filePath, { sha1: hashes?.sha1, sha512: hashes?.sha512 }, expectedSize);
}

export async function downloadCardboardRelease(url: string, filePath: string, sha256: string, expectedSize: number) {
  if (!/^https:\/\/github\.com\/slyphmp4\/Cardboard\/releases\/download\/v?26\.[234]\.\d+\/Cardboard-26\.[234]\.\d+\.jar$/.test(url) ||
      !/^[0-9a-f]{64}$/.test(sha256)) throw new Error("Invalid Cardboard release artifact");
  return downloadVerifiedFile(url, filePath, { sha256 }, expectedSize);
}

async function downloadVerifiedFile(
  url: string, filePath: string, hashes?: { sha1?: string; sha512?: string; sha256?: string }, expectedSize?: number
) {
  const maxBytes = 512 * 1024 * 1024;
  if (!hashes || (!hashes.sha1 && !hashes.sha512 && !hashes.sha256) ||
      (hashes.sha1 !== undefined && !/^[0-9a-f]{40}$/i.test(hashes.sha1)) ||
      (hashes.sha512 !== undefined && !/^[0-9a-f]{128}$/i.test(hashes.sha512))) {
    throw new Error("Missing or invalid Modrinth download checksum");
  }
  if (expectedSize !== undefined && (!Number.isSafeInteger(expectedSize) || expectedSize <= 0 || expectedSize > maxBytes)) {
    throw new Error("Invalid Modrinth download size");
  }
  const signal = AbortSignal.timeout(5 * 60_000);
  const validateUrl = (value: string) => {
    const target = new URL(value);
    const trusted = hashes.sha256
      ? ["github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"].includes(target.hostname)
      : target.hostname === "cdn.modrinth.com";
    if (target.protocol !== "https:" || !trusted ||
        target.username || target.password || (target.port && target.port !== "443")) {
      throw new Error("Unsafe Modrinth download URL");
    }
    return target;
  };
  let target = validateUrl(url);
  let res: Response | undefined;
  for (let redirects = 0; redirects <= 5; redirects++) {
    res = await fetch(target, { redirect: "manual", signal });
    if (![301, 302, 303, 307, 308].includes(res.status)) break;
    const location = res.headers.get("location");
    await res.body?.cancel();
    if (!location || redirects === 5) throw new Error("Invalid Modrinth download redirect");
    target = validateUrl(new URL(location, target).href);
  }
  if (!res?.ok || !res.body) {
    await res?.body?.cancel();
    throw new Error("Modrinth download failed: " + (res?.status ?? "no response"));
  }
  const sha1 = crypto.createHash("sha1");
  const sha256 = hashes.sha256 ? crypto.createHash("sha256") : undefined;
  const sha512 = crypto.createHash("sha512");
  let bytes = 0;
  const hashStream = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > maxBytes || (expectedSize !== undefined && bytes > expectedSize)) {
        callback(new Error("Modrinth download exceeds expected size"));
        return;
      }
      sha256?.update(chunk);
      sha1.update(chunk);
      sha512.update(chunk);
      callback(null, chunk);
    },
  });
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    handle = await fs.open(filePath, "wx");
    await pipeline(Readable.fromWeb(res.body as any), hashStream, handle.createWriteStream(), { signal });
    if (!bytes || (expectedSize !== undefined && bytes !== expectedSize) ||
        (hashes.sha256 !== undefined && sha256?.digest("hex") !== hashes.sha256) ||
        (hashes.sha1 !== undefined && sha1.digest("hex") !== hashes.sha1.toLowerCase()) ||
        (hashes.sha512 !== undefined && sha512.digest("hex") !== hashes.sha512.toLowerCase())) {
      throw new Error("Download integrity check failed");
    }
    await handle.close();
    handle = undefined;
  } catch (error) {
    if (handle) {
      await handle.close().catch(() => {});
      await fs.rm(filePath, { force: true }).catch(() => {});
    }
    // Cancel a body that was never consumed (for example, an exclusive-open collision).
    if (!res.body.locked) await res.body.cancel().catch(() => {});
    throw error;
  }
}
