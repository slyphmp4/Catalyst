import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { analyticsRevision } from "./analytics-file";
import type { AnalyticsSnapshot, AnalyticsSnapshotResult } from "@shared/types";

function readInWorker(root: string, revision: string): Promise<AnalyticsSnapshot> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(join(__dirname, "analytics-worker.js"), { workerData: { root, revision } });
    let snapshot: AnalyticsSnapshot | null = null;
    const timeout = setTimeout(() => { void worker.terminate(); }, 30_000);
    worker.once("message", value => { snapshot = value; });
    worker.once("error", reject);
    worker.once("exit", code => {
      clearTimeout(timeout);
      if (code === 0 && snapshot) resolve(snapshot);
      else reject(new Error("Could not read the analytics snapshot"));
    });
  });
}

/** Coalesce reads of one revision and limit concurrent large JSON parses to one. */
export class AnalyticsSnapshots {
  private readonly cache = new Map<string, AnalyticsSnapshot>();
  private readonly pending = new Map<string, Promise<AnalyticsSnapshot>>();
  private queue = Promise.resolve();

  constructor(private readonly read = readInWorker) {}

  async get(root: string, knownRevision?: string): Promise<AnalyticsSnapshotResult> {
    // Recheck the file, including link and size policy, even for cache hits.
    const revision = await analyticsRevision(root);
    if (knownRevision === revision) return { success: true, revision, unchanged: true };
    const hit = this.cache.get(revision);
    if (hit) return { success: true, revision, data: hit };

    let work = this.pending.get(revision);
    if (!work) {
      work = this.queue.then(() => this.read(root, revision)).then(async data => {
        if (await analyticsRevision(root) !== revision) throw new Error("Analytics file changed");
        if (this.cache.size >= 3) this.cache.delete(this.cache.keys().next().value!);
        this.cache.set(revision, data);
        return data;
      }).finally(() => this.pending.delete(revision));
      this.pending.set(revision, work);
      this.queue = work.then(() => undefined, () => undefined);
    }
    return { success: true, revision, data: await work };
  }
}
