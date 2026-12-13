// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import type { AnalyticsData } from "@shared/types";
import { summarizeAnalytics } from "../../../main/lib/analytics-summary";
import { AnalyticsSnapshots } from "../../../main/lib/analytics-snapshots";
import { ANALYTICS_FILE, analyticsRevision, readAnalyticsFile } from "../../../main/lib/analytics-file";

const source = {
  overview: { uniquePlayers: 12000, hourlyJoins: { 0: 30, 7: 10 } },
  lastUpdated: "2026-01-02T03:04:05Z",
  clients: [], players: [],
} as unknown as AnalyticsData;

test("bounds histories and ranks players without losing full-population totals or client counts", () => {
  const players = Array.from({ length: 12000 }, (_, i) => ({
    uuid: String(i), name: "Player" + i, online: false, totalPlayTimeSeconds: i,
    clientBrand: i % 2 ? "vanilla" : "Fabric Loader", ignored: "not for the UI",
  }));
  const timeline = Array.from({ length: 7200 }, (_, i) => ({ timestamp: String(i), players: i }));
  const snapshot = summarizeAnalytics({ ...source, players, timeline } as unknown as AnalyticsData);
  expect(snapshot.profileCount).toBe(12000);
  expect(snapshot.overview.uniquePlayers).toBe(12000);
  expect(snapshot.overview.hourlyJoins).toEqual({ 0: 30, 7: 10 });
  expect(snapshot.players.map(p => p.uuid)).toEqual(players.slice(-10).reverse().map(p => p.uuid));
  expect(snapshot.players[0]).not.toHaveProperty("ignored");
  expect(snapshot.timeline).toEqual(timeline.slice(-72));
  expect(snapshot.clients).toEqual([{ client: "Fabric", count: 6000 }, { client: "Vanilla", count: 6000 }]);
  expect(players[0].uuid).toBe("0");
});

test("supports older empty series and stable ties, and prefers the plugin's client aggregates", () => {
  const clients = Array.from({ length: 8 }, (_, i) => ({ client: "Client " + i, count: 100 - i }));
  const players = Array.from({ length: 20 }, (_, i) => ({ uuid: String(i), totalPlayTimeSeconds: 30 }));
  const result = summarizeAnalytics({ ...source, clients, players } as AnalyticsData);
  expect(result.players.map(p => p.uuid)).toEqual(players.slice(0, 10).map(p => p.uuid));
  expect(result.clients).toEqual(clients.slice(0, 6));
  expect(result.tps).toEqual([]);
  expect(result.memory).toEqual([]);
  expect(() => summarizeAnalytics({} as AnalyticsData)).toThrow(/Incomplete/);
});

describe("analytics file cache", () => {
  let root: string;
  let file: string;
  const parse = vi.fn(async (dir: string, revision: string) =>
    summarizeAnalytics(await readAnalyticsFile(dir, revision)));
  let snapshots: AnalyticsSnapshots;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "catalyst-analytics-"));
    file = path.join(root, ANALYTICS_FILE);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify(source));
    parse.mockClear();
    snapshots = new AnalyticsSnapshots(parse);
  });
  afterEach(async () => {
    await fs.rm(root, { force: true, recursive: true });
  });

  test("coalesces reads, avoids retransmission and rejects a replaced file under its old revision", async () => {
    const [first, second] = await Promise.all([snapshots.get(root), snapshots.get(root)]);
    expect(first).toEqual(second);
    if (!first.success) throw new Error(first.error);
    expect(await snapshots.get(root, first.revision)).toEqual({
      success: true, revision: first.revision, unchanged: true,
    });
    expect(await snapshots.get(root)).toEqual(first);
    expect(parse).toHaveBeenCalledTimes(1);
    await fs.writeFile(file, JSON.stringify({ ...source, lastUpdated: "later" }));
    await expect(readAnalyticsFile(root, first.revision)).rejects.toThrow(/changed/);
    const fresh = await snapshots.get(root, first.revision);
    expect(fresh).toMatchObject({ success: true, data: { lastUpdated: "later" } });
    expect(parse).toHaveBeenCalledTimes(2);
  });

  test("does not cache parse failures or release results after a concurrent rewrite", async () => {
    await fs.writeFile(file, "{");
    await expect(snapshots.get(root)).rejects.toThrow();
    await expect(snapshots.get(root)).rejects.toThrow();
    expect(parse).toHaveBeenCalledTimes(2);
    await fs.writeFile(file, JSON.stringify(source));
    parse.mockImplementationOnce(async () => {
      await fs.writeFile(file, JSON.stringify({ ...source, lastUpdated: "replacement" }));
      return summarizeAnalytics(source);
    });
    await expect(snapshots.get(root)).rejects.toThrow(/changed/);
    expect(await snapshots.get(root)).toMatchObject({ data: { lastUpdated: "replacement" } });
  });

  test("rechecks hard links, missing files and the size cap even on a known revision", async () => {
    const revision = await analyticsRevision(root);
    await fs.link(file, path.join(root, "alias"));
    await expect(snapshots.get(root, revision)).rejects.toThrow(/linked/);
    await fs.unlink(file);
    await expect(snapshots.get(root, revision)).rejects.toThrow();
    await fs.writeFile(file, "");
    await fs.truncate(file, 64 * 1024 * 1024 + 1);
    await expect(snapshots.get(root, revision)).rejects.toThrow(/size/);
    expect(parse).not.toHaveBeenCalled();
  });
});
