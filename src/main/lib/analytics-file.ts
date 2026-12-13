import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import type { Stats } from "node:fs";
import { assertRegularServerFile, resolveSafeServerPath } from "./safety";
import type { AnalyticsData } from "@shared/types";

export const ANALYTICS_FILE = "plugins/CatalystAnalytics/data/analytics.json";
const MAX_BYTES = 64 * 1024 * 1024;

function fingerprint(file: string, info: Stats): string {
  if (!info.isFile() || info.nlink !== 1 || info.size > MAX_BYTES) {
    throw new Error("Invalid analytics file or size");
  }
  return createHash("sha256").update(JSON.stringify([
    file, info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs,
  ])).digest("hex");
}

export async function analyticsRevision(root: string) {
  const file = resolveSafeServerPath(root, ANALYTICS_FILE);
  return fingerprint(file, await assertRegularServerFile(file));
}

// Read only the checked size and reject a partial write or replacement mid-read.
export async function readAnalyticsFile(root: string, revision: string): Promise<AnalyticsData> {
  const file = resolveSafeServerPath(root, ANALYTICS_FILE);
  const handle = await open(file, "r");
  try {
    const stat = await handle.stat();
    if (fingerprint(file, stat) !== revision) throw new Error("Analytics file changed");
    const buffer = Buffer.alloc(stat.size);
    for (let offset = 0; offset < stat.size;) {
      const { bytesRead } = await handle.read(buffer, offset, stat.size - offset, offset);
      if (!bytesRead) throw new Error("Incomplete analytics file");
      offset += bytesRead;
    }
    if (await analyticsRevision(root) !== revision) throw new Error("Analytics file changed");
    return JSON.parse(buffer.toString("utf8")) as AnalyticsData;
  } finally {
    await handle.close();
  }
}
