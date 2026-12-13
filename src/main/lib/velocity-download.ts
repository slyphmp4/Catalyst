import fs from "fs/promises";
import crypto from "crypto";
import { Readable, Transform } from "stream";
import { pipeline } from "stream/promises";
import { isVelocityVersion } from "@shared/velocity-policy";
import { sanitizeDownloadFileName } from "./safety";

const BASE = "https://fill.papermc.io/v3/projects/velocity";
const USER_AGENT = "Catalyst/1.3.0 (https://github.com/slyphmp4/catalyst)";
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid Velocity build metadata");
  return value as Record<string, unknown>;
}
export type VelocityArtifact = {
  url: string; filename: string; jarFile: string; hashes: { sha256: string };
  build: number; channel: string;
};
export function selectVelocityArtifact(version: string, raw: unknown): VelocityArtifact {
  if (!isVelocityVersion(version) || !Array.isArray(raw) || raw.length > 20000) throw new Error("Invalid Velocity build catalog");
  const snapshot = version.endsWith("-SNAPSHOT");
  const builds = raw.map(record).filter(build => Number.isSafeInteger(build.id) && Number(build.id) > 0 &&
    (snapshot ? ["ALPHA","BETA","EXPERIMENTAL","UNSTABLE","STABLE","RECOMMENDED"].includes(String(build.channel)) : ["STABLE","RECOMMENDED"].includes(String(build.channel))))
    .sort((a,b) => Number(b.id)-Number(a.id));
  for (const build of builds) {
    const downloads = record(build.downloads);
    const rawArtifact = downloads["server:default"] ?? downloads["proxy:default"];
    if (!rawArtifact) continue;
    const artifact = record(rawArtifact);
    const sha256 = record(artifact.checksums).sha256;
    if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(sha256) ||
        typeof artifact.name !== "string" || typeof artifact.url !== "string") throw new Error("Invalid Velocity artifact");
    const filename = sanitizeDownloadFileName(artifact.name);
    const url = new URL(artifact.url);
    if (!filename.toLowerCase().endsWith(".jar") || url.origin !== "https://fill-data.papermc.io" ||
        url.username || url.password || url.search || url.hash ||
        url.pathname !== "/v1/objects/" + sha256.toLowerCase() + "/" + encodeURIComponent(filename)) {
      throw new Error("Untrusted Velocity artifact URL");
    }
    return { url: url.href, filename, jarFile: "velocity.jar", hashes: {sha256}, build: Number(build.id), channel: String(build.channel) };
  }
  throw new Error("No suitable build for Velocity " + version);
}
export async function resolveVelocityDownload(version: string, fetcher: typeof fetch = fetch): Promise<VelocityArtifact> {
  if (!isVelocityVersion(version)) throw new Error("Invalid Velocity release");
  const response = await fetcher(BASE + "/versions/" + encodeURIComponent(version) + "/builds", {
    signal: AbortSignal.timeout(15000), redirect: "error", headers: {Accept:"application/json","User-Agent":USER_AGENT},
  });
  if (!response.ok) throw new Error("Velocity builds HTTP " + response.status);
  return selectVelocityArtifact(version, await response.json());
}

/** Only the exact official artifact is accepted; no redirects or unbounded buffering. */
export async function downloadVelocityArtifact(artifact: VelocityArtifact, target: string,
  progress: (bytes:number,total:number)=>void = ()=>{}, fetcher: typeof fetch = fetch): Promise<void> {
  const url = new URL(artifact.url);
  const hash = artifact.hashes.sha256.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hash) || url.origin !== "https://fill-data.papermc.io" ||
      url.username || url.password || url.search || url.hash ||
      url.pathname !== "/v1/objects/" + hash + "/" + encodeURIComponent(sanitizeDownloadFileName(artifact.filename))) {
    throw new Error("Untrusted Velocity artifact URL");
  }
  const signal = AbortSignal.timeout(180000);
  const res = await fetcher(url.href,{redirect:"error",signal,headers:{"User-Agent":USER_AGENT}});
  if (!res.ok || !res.body) throw new Error("Velocity download HTTP " + res.status);
  const total = Number(res.headers.get("content-length") ?? 0);
  const limit = 128 * 1024 * 1024;
  if (!Number.isSafeInteger(total) || total < 0 || total > limit) { await res.body.cancel(); throw new Error("Invalid Velocity download length"); }
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  let bytes = 0;
  const checksum = crypto.createHash("sha256");
  try {
    handle = await fs.open(target,"wx");
    const verify = new Transform({transform(chunk:Buffer,_encoding,callback) {
      bytes += chunk.length;
      if (bytes > limit || (total && bytes > total)) { callback(new Error("Velocity download exceeds size limit")); return; }
      checksum.update(chunk);
      progress(bytes,total);
      callback(null,chunk);
    }});
    await pipeline(Readable.fromWeb(res.body as any),verify,handle.createWriteStream(),{signal});
    if (bytes < 22 || (total && bytes !== total) || checksum.digest("hex") !== hash) throw new Error("Velocity SHA-256 integrity check failed");
    await handle.close();
    handle = undefined;
  } catch (error) {
    if (handle) { await handle.close().catch(()=>{}); await fs.rm(target,{force:true}).catch(()=>{}); }
    if (!res.body.locked) await res.body.cancel().catch(()=>{});
    throw error;
  }
}
