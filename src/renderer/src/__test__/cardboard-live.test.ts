// @vitest-environment node
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import fs from "fs/promises";
import os from "os";
import path from "path";
import type { BrowserWindow } from "electron";
import { listServerVersions } from "../../../main/lib/server-version-catalog";
import { cardboardSource } from "../../../main/lib/cardboard-catalog";
import { selectVelocityPort } from "../../../main/lib/velocity-config";
import { analyticsRevision, readAnalyticsFile } from "../../../main/lib/analytics-file";
import { createBackupArchive } from "../../../main/lib/backup-archive";
import { extractBackupArchive } from "../../../main/lib/backup-extract";
import { verifyCardboard } from "../../../main/lib/cardboard-runtime";
import { cardboardTarget } from "@shared/cardboard-policy";
import {
  type ModrinthInstallEntry, installModrinthProject, listModrinthInstalls, listModrinthVersions, previewFabricInstall,
  removeModrinthInstall, searchModrinthProjects,
} from "../../../main/lib/modrinth";

// Explicit opt-in only. This test accepts the EULA for isolated loopback servers.
const live = process.env.CATALYST_CARDBOARD_LIVE_TEST === "1";
let profile: string;
vi.mock("electron", () => ({ app: { getPath: () => profile, getAppPath: () => process.cwd() } }));
vi.mock("../../../main/lib/ngrok-manager", () => ({
  isNgrokEnabled: async () => false, isAuthtokenConfigured: async () => false,
}));
beforeAll(async () => {
  if (live) profile = await fs.mkdtemp(path.join(os.tmpdir(), "catalyst-cardboard-live-"));
});
afterAll(async () => {
  if (profile) await fs.rm(profile, { recursive: true, force: true, maxRetries: 3 });
});

async function installMixedContent(root: string, game: string, jarFile: string | undefined) {
  const { loader, systems } = await verifyCardboard(root, game, jarFile);
  const runtime = { minecraft: game, fabricloader: loader, java: "25", includeLoaderLibraries: true, hybrid: { systems } };
  const expected = [
    { slug: "lithium", type: "mod", file: /lithium-fabric/i },
    { slug: "luckperms", type: "plugin", file: /luckperms-bukkit/i },
  ] as const;
  const installed: ModrinthInstallEntry[] = [];
  for (const { slug, type, file } of expected) {
    const target = cardboardTarget(type, game);
    const result = await searchModrinthProjects({ ...target, query: slug, limit: 5 }, runtime.hybrid);
    const hit = result.hits.find(item => item.slug === slug);
    if (!hit) throw new Error("Missing " + slug + " in " + type + " results for " + game + ": " + JSON.stringify(result.hits.map(item => item.slug)));
    const versions = await listModrinthVersions(hit.projectId, target.loader, game, runtime.hybrid);
    const selected = versions.find(v => v.versionType === "release");
    if (!selected) throw new Error("Missing stable version for " + slug);
    expect(selected.fileName).toMatch(file);
    const request = { ...target, projectId: hit.projectId, title: hit.title, slug, versionId: selected.id };
    const plan = await previewFabricInstall(root, request, runtime);
    const done = await installModrinthProject(root, { ...request, approvedPlan: plan.token }, runtime);
    if (!done.success || !done.entry) throw new Error(done.error ?? "Missing installed entry");
    console.log("Verified hybrid installation", type, done.entry.fileName);
    installed.push(done.entry);
  }
  for (const entry of installed) expect(await listModrinthInstalls(root, entry.projectType)).toContainEqual(entry);
  return { installed, runtime };
}

for (const target of ["26.2", "26.3", "26.4", "official"]) {
  test.skipIf(!live)("hybrid creation, restart, analytics and backup · " + target, async ctx => {
    const { versions } = await listServerVersions("Cardboard");
    console.log("Stable Cardboard catalog", versions);
    const game = target === "official" ? versions.find(v => cardboardSource(v) === "official") : target;
    if (!game) return ctx.skip("Upstream has no stable Fabric releases with a matching API");
    expect(versions).toContain(game);
    const { createServer, acceptEula, getServers, updateCardboard } = await import("../../../main/lib/server-manager");
    const { isRunning, startServer, stopServer, restartServer, getServerLogs } = await import("../../../main/lib/server-runner");
    let status = "";
    const window = { isDestroyed: () => false, webContents: {
      send: (event: string, value: { status: string }) => { if (event === "serverStatus") status = value.status; }
    }} as unknown as BrowserWindow;
    const created = await createServer({ name: "hybrid-" + game, framework: "Cardboard", version: game,
      ramMB: 2048, enableAnalytics: true }, window);
    if (!created.server) throw new Error(created.error);
    const { id, serverPath: root, cardboard, jarFile, fabricLoaderVersion } = created.server;
    console.log("Installed", game, cardboard, fabricLoaderVersion);
    expect(cardboard?.source).toBe(cardboardSource(game));
    expect((await getServers()).filter(s => s.serverPath === root).map(s => s.id)).toEqual([id]);
    const mixed = game === "26.2" ? await installMixedContent(root, game, jarFile) : undefined;
    const port = await selectVelocityPort(new Set());
    await fs.writeFile(path.join(root, "server.properties"), [
      "server-ip=127.0.0.1", "server-port=" + port, "online-mode=true", "enable-query=false", "enable-rcon=false",
      "view-distance=3", "simulation-distance=3", "level-type=minecraft:flat", "generate-structures=false", "max-players=1"
    ].join("\n") + "\n");
    expect(await acceptEula(id)).toMatchObject({ success: true });
    const logs = () => getServerLogs(id).map(item => item.text).join("\n");
    async function waitForBoot() {
      const deadline = Date.now() + 210000;
      while (status !== "Online" && isRunning(id) && Date.now() < deadline) await new Promise(r => setTimeout(r, 300));
      if (status !== "Online" || !isRunning(id)) throw new Error("Cardboard failed to boot\n" + logs().slice(-6000));
      console.log("Ready", game, logs().split("\n").filter(l => /CatalystAnalytics|Done \(/.test(l)).slice(-6));
    }
    try {
      expect(await startServer(id, window)).toMatchObject({ success: true });
      await waitForBoot();
      expect(await restartServer(id, window)).toMatchObject({ success: true });
      await waitForBoot();
      expect(await stopServer(id, window)).toMatchObject({ success: true });
      expect(isRunning(id)).toBe(false);
      expect(logs()).toMatch(/CatalystAnalytics .*enabled!/);
      expect(await readAnalyticsFile(root, await analyticsRevision(root))).toBeTruthy();
      if (mixed) {
        const messages = logs().split("\n").filter(l => /lithium|LuckPerms/i.test(l));
        console.log("Hybrid server log", messages.slice(-15));
        expect(messages.some(l => /lithium/i.test(l))).toBe(true);
        expect(messages.some(l => /LuckPerms.*Successfully enabled/i.test(l))).toBe(true);
        expect(await updateCardboard(id, "update", () => isRunning(id))).toEqual({ success: true, changed: false });
      }
      const zip = path.join(profile, game + ".zip");
      const restored = path.join(profile, game + "-restored");
      await fs.mkdir(restored);
      await createBackupArchive(root, zip, "backups");
      await extractBackupArchive(zip, restored);
      expect(await verifyCardboard(restored, game, jarFile)).toEqual(await verifyCardboard(root, game, jarFile));
      for (const entry of mixed?.installed ?? []) {
        expect(await listModrinthInstalls(restored, entry.projectType)).toContainEqual(entry);
        const removed = await removeModrinthInstall(root, entry.projectId, entry.projectType, mixed!.runtime);
        expect(removed.success, removed.error).toBe(true);
      }
      for (const file of ["world/level.dat", "plugins/CatalystAnalytics.jar", "server.properties"]) {
        expect((await fs.readFile(path.join(restored, file))).equals(await fs.readFile(path.join(root, file)))).toBe(true);
      }
    } finally {
      if (isRunning(id)) await stopServer(id, window);
    }
  }, 720000);
}
