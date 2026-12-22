// @vitest-environment node
import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import AdmZip from "adm-zip";
import { cardboardSource, createCardboardCatalog, FABRIC_API, CARDBOARD, ICOMMON, forkBuilds } from "../../../main/lib/cardboard-catalog";
import { supportsCardboardTarget, cardboardTarget } from "@shared/cardboard-policy";
import { acquireServerLifecycleLock } from "../../../main/lib/server-lifecycle-lock";
import { createBackupArchive } from "../../../main/lib/backup-archive";
import { extractBackupArchive } from "../../../main/lib/backup-extract";
import { replaceServerFiles } from "../../../main/lib/backup-restore";

const game = "26.4";
function jar(name: string, value: string, common?: Buffer) {
  const zip = new AdmZip();
  zip.addFile(name, Buffer.from(value));
  if (common) zip.addFile("META-INF/jars/common.jar", common);
  return zip.toBuffer();
}
function mod(id: string, depends: Record<string, string> = {}, version = "1.0", common?: Buffer) {
  return jar("fabric.mod.json", JSON.stringify({ schemaVersion: 1, id, depends, version,
    jars: common ? [{file: "META-INF/jars/common.jar"}] : [] }), common);
}
const common = mod("icommon");
const loader = mod("fabricloader", {}, "0.20.1");
const api = mod("fabric-api", { fabricloader: ">=0.19.0" }, "0.170.0");
const card = mod("cardboard", { "fabric-api": ">=0.169.0", minecraft: game, icommon: "*", java: ">=25" }, "26.4.3", common);
const sha = (data: Buffer, alg = "sha512") => createHash(alg).update(data).digest("hex");
function release(version: string, data = card) {
  const name = "Cardboard-" + version + ".jar";
  return { tag_name: "v" + version, draft: false, prerelease: false, assets: [
    { name, state: "uploaded", size: data.length, digest: "sha256:" + sha(data,"sha256"),
      browser_download_url: "https://github.com/slyphmp4/Cardboard/releases/download/v" + version + "/" + name }
  ] };
}
function version(project: string, data: Buffer, games = [game], loaders = ["fabric"], id = project + "ver") {
  return { id, project_id: project, loaders, game_versions: games, version_number: project === FABRIC_API ? "0.170.0" : "1.0",
    version_type: "release", date_published: "2026-03-01", files: [{ primary: true, filename: project + ".jar",
      url: "https://cdn.modrinth.com/data/" + project + "/versions/" + id + "/file.jar", size: data.length, hashes: { sha512: sha(data) } }] };
}
const binary = (data: Buffer) => new Response(new Uint8Array(data));

test("published fork JARs are matched exactly, per game, with numeric patch order and no preview fallback", () => {
  const result = forkBuilds([release("26.4.12"), release("26.4.9"), release("26.3.7"), release("26.2.1"),
    { ...release("26.2.8"), draft: true }, { ...release("26.3.10"), prerelease: true },
    { ...release("26.4.20"), assets: release("26.3.7").assets }, release("26.1.1"), release("26.5.0")]);
  assert.deepEqual([...result.values()].map(item => item.version), ["26.4.12","26.3.7","26.2.1"]);
  for (const id of ["26.1", "26.1.2", "1.21.1"]) assert.equal(cardboardSource(id), "official");
  for (const id of ["26.2.1", "26.5", "26.4-rc1", "26.4/.."]) assert.equal(cardboardSource(id), undefined);
});

test("official catalog intersects stable games, stable Cardboard, and Fabric API and never fills a fork outage", async () => {
  const all = ["26.4", "26.1.2", "1.21.11", "1.21.1", "1.20.1"];
  const list = createCardboardCatalog(async url => {
    const s = String(url);
    if (s.includes("api.github.com")) return new Response(null, {status: 503});
    if (s.includes("fabricmc.net")) return Response.json(all.map(version => ({ version, stable: true })));
    if (s.includes(FABRIC_API)) return Response.json([version(FABRIC_API, api, all.slice(0,4))]);
    return Response.json([version(CARDBOARD, card, [game, "26.1.2", "1.20.1"]),
      { ...version(CARDBOARD, card, ["1.21.11"]), version_type: "beta" },
      version(CARDBOARD, card, ["1.21.1"], ["quilt"])]);
  });
  assert.deepEqual([...(await list()).keys()], ["26.1.2"]);
  for (const platform of ["forge","neoforge","quilt","velocity","bungeecord","sponge","folia"]) {
    assert.equal(supportsCardboardTarget("plugin", [platform]), false);
    assert.equal(supportsCardboardTarget("mod", [platform]), false);
  }
  assert.throws(() => cardboardTarget("unknown" as "mod", game));
});

test("official builds must have a stable API that also meets their exact constraints", async () => {
  const games = ["26.1.2", "1.21.1"];
  const list = createCardboardCatalog(async url => {
    const s = String(url);
    if (s.includes("api.github.com")) return Response.json([]);
    if (s.includes("fabricmc.net")) return Response.json(games.map(version => ({ version, stable: true })));
    if (s.includes(FABRIC_API)) return Response.json([version(FABRIC_API, api, games)]);
    return Response.json([
      { ...version(CARDBOARD, card, games, ["fabric"], "TooNew"), date_published: "2026-03-03",
        dependencies: [{ project_id: FABRIC_API, version_id: "Missing", dependency_type: "required" }] },
      { ...version(CARDBOARD, card, games, ["fabric"], "Incompatible"), date_published: "2026-03-02",
        dependencies: [{ project_id: FABRIC_API, version_id: FABRIC_API + "ver", dependency_type: "incompatible" }] },
      version(CARDBOARD, card, ["26.1.2"], ["fabric"], "Compatible"),
    ]);
  });
  const result = await list();
  assert.deepEqual([...result.keys()], ["26.1.2"]);
  assert.equal(result.get("26.1.2")?.card.versionId, "Compatible");
});

test("create, stage failure, failed commit, offline rollback, backup restore, and mixed catalog round trip", async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "catalyst-cardboard-"));
  const root = path.join(temp, "server");
  await fs.mkdir(root);
  const oldFetch = globalThis.fetch;
  let offline = false;
  const releases = [release("26.4.3"), release("26.2.28"), release("26.3.3")];
  const games = ["26.4","26.3","26.2","26.1.2","1.21.1"];
  const older = new Map(["26.2", "26.3"].map((v, i) => {
    const data = mod("cardboard", { minecraft: v, icommon: "*" }, releases[i + 1].tag_name.slice(1), common);
    releases[i + 1] = release(releases[i + 1].tag_name.slice(1), data);
    return [releases[i + 1].assets[0].browser_download_url, data] as const;
  }));
  const official = mod("cardboard", { "fabric-api": "*", icommon: "*" });
  const fixtures = new Map<string, Buffer>([[FABRIC_API, api],[ICOMMON, common],[CARDBOARD, official],
    ["DualMod", mod("demo", { "fabric-api": "*" })],
    ["DualPlugin", jar("plugin.yml", "name: Demo\nmain: example.Demo\napi-version: '1.21'\ndepend: [Lib]\n")],
    ["NewPlugin", jar("plugin.yml", "name: Demo\nmain: example.Demo\napi-version: '26.4'\ndepend: [Lib]\n")],
    ["Lib", jar("plugin.yml", "name: Lib\nmain: example.Lib\n")],
    ["Proxy", jar("velocity-plugin.json", "{}")],
    ["TooNew", jar("plugin.yml", "name: New\nmain: example.New\napi-version: '26.5'\n")],
  ]);
  const library = version("Lib", fixtures.get("Lib")!, [game], ["bukkit"]);
  const dual = version("Dual", fixtures.get("DualMod")!, [game], ["fabric"], "DualMod");
  const plugin = version("Dual", fixtures.get("DualPlugin")!, [game], ["paper","velocity"], "DualPlugin");
  const newer = version("Dual", fixtures.get("NewPlugin")!, [game], ["spigot"], "NewPlugin");
  const dependency = (project_id: string) => ({ project_id, dependency_type: "required" });
  const catalog = [
    version(FABRIC_API, api), version(FABRIC_API, api, [game], ["fabric"], "FutureApi"),
    { ...dual, dependencies: [{ version_id: FABRIC_API + "ver", dependency_type: "required" }] },
    { ...plugin, dependencies: [dependency("Lib")] }, { ...newer, dependencies: [dependency("Lib")] },
    { ...library, dependencies: [{ project_id: FABRIC_API, version_id: "FutureApi", dependency_type: "incompatible" }] },
    version("Proxy",fixtures.get("Proxy")!, [game], ["spigot"]),
    version("TooNew",fixtures.get("TooNew")!, [game], ["paper"]),
    version("Wrong",card, ["26.3"], ["paper"]), version("Wrong",card,[game],["velocity"]),
    { ...version("Conflict", card, [game], ["paper"]), dependencies: [{project_id: CARDBOARD, dependency_type:"incompatible"}] },
  ];
  const lookups: URL[] = [];
  globalThis.fetch = async raw => {
    if (offline) throw new Error("offline");
    const u = new URL(String(raw));
    const route = u.pathname.split("/");
    if (u.hostname === "api.github.com") return Response.json(releases);
    if (u.hostname === "github.com") return binary(older.get(u.href) ?? card);
    if (u.hostname === "maven.fabricmc.net") return binary(loader);
    if (u.hostname === "meta.fabricmc.net") {
      if (u.pathname.endsWith("/game")) return Response.json(games.map(version => ({version,stable:true})));
      if (u.pathname.endsWith("/installer")) return Response.json([{version:"1.2.3",stable:true}]);
      if (u.pathname.endsWith("/jar")) return binary(loader);
      return Response.json([{loader:{version:"0.20.1",stable:true}}]);
    }
    const project = route[3];
    if (u.hostname === "cdn.modrinth.com") return binary(fixtures.get(route[4]) ?? fixtures.get(route[2])!);
    if (route[2] === "search") {
      lookups.push(u);
      return Response.json({ total_hits: 3, hits: ["Dual","Wrong","Conflict"].map(project_id =>
        ({project_id,title:project_id,server_side:"required",categories:["fabric","paper"]})) });
    }
    if (route[2] === "version") return Response.json(catalog.find(v => v.id === project));
    if (route[4] === "version") {
      lookups.push(u);
      if ([FABRIC_API, CARDBOARD, ICOMMON].includes(project)) return Response.json([version(project, fixtures.get(project)!, games)]);
      return Response.json(catalog.filter(v => v.project_id === project));
    }
    return Response.json({ title:project, slug:project, server_side:"required" });
  };
  try {
    const { applyCardboard, verifyCardboard, HYBRID_LAUNCHER, assertCardboardEditable } = await import("../../../main/lib/cardboard-runtime");
    const { cardboardCatalog } = await import("../../../main/lib/cardboard-catalog");
    const { listModrinthVersions, previewFabricInstall, installModrinthProject, listModrinthInstalls, removeModrinthInstall,
      updateModrinthInstall, searchModrinthProjects } = await import("../../../main/lib/modrinth");
    const { assertNoPendingRestore, markRestorePending, clearPendingRestore } = await import("../../../main/lib/restore-guard");
    for (const gameId of ["26.2","26.3","26.1.2","1.21.1"]) {
      const fixture = path.join(temp, gameId);
      await fs.mkdir(fixture);
      await applyCardboard(fixture, gameId, "25", "create");
      assert.equal((await verifyCardboard(fixture, gameId, HYBRID_LAUNCHER)).info.source,cardboardSource(gameId));
      assert.equal((await fs.readdir(path.join(fixture,"mods"))).length, cardboardSource(gameId) === "fork" ? 2 : 3);
    }
    const lock = acquireServerLifecycleLock("hybrid");
    assert.ok(lock);
    assert.equal(acquireServerLifecycleLock("hybrid"), null);
    lock();
    await assert.rejects(applyCardboard(root, game, "21", "create"), /java/);
    await applyCardboard(root, game, "25", "create");
    const state = await verifyCardboard(root, game, HYBRID_LAUNCHER);
    assert.equal(state.info.version, "26.4.3");
    assert.equal((await fs.readdir(path.join(root,"mods"))).length, 2);
    for (const p of ["mods", "mods/CATALYST-Cardboard.jar", "mods\\catalyst-fabric-api.jar", HYBRID_LAUNCHER, ".catalyst/cardboard.json"]) {
      assert.throws(() => assertCardboardEditable(p));
    }
    const runtime = { minecraft: game, fabricloader: state.loader, java: "25", includeLoaderLibraries: true, hybrid: { systems: state.systems } };
    const plugins = cardboardTarget("plugin", game);
    const mods = cardboardTarget("mod", game);
    const result = await searchModrinthProjects({query:"",...plugins}, runtime.hybrid);
    assert.deepEqual(result.hits.map(hit => hit.projectId), ["Dual"]);
    assert.equal(result.conflicts?.length, 1);
    assert.equal((await listModrinthVersions("Wrong", plugins.loader, game, runtime.hybrid)).length, 0);
    assert.equal(lookups.filter(u => u.pathname.includes("/Wrong/")).length, 1);
    assert.equal(lookups.find(u => u.pathname.includes("/Wrong/"))?.searchParams.get("game_versions"), '["26.4"]');
    for (const projectId of ["Wrong", "Conflict", "Proxy", "TooNew"]) {
      await assert.rejects(previewFabricInstall(root, { ...plugins, projectId, versionId: projectId + "ver" }, runtime));
    }
    const req = {projectId:"Dual", ...mods, versionId:"DualMod"};
    const other = {projectId:"Dual", ...plugins, versionId:"DualPlugin"};
    await assert.rejects(previewFabricInstall(root, { ...req, versionId:"DualPlugin" }, runtime));
    assert.equal((await installModrinthProject(root, req, runtime)).success, false);
    for (const item of [req, other]) {
      const preview = await previewFabricInstall(root, item, runtime);
      const done = await installModrinthProject(root, { ...item, approvedPlan: preview.token }, runtime);
      assert.equal(done.success, true, done.error);
    }
    assert.equal((await listModrinthInstalls(root,"mod")).length, 1);
    assert.equal((await listModrinthInstalls(root,"plugin")).length, 2);
    assert.equal((await removeModrinthInstall(root,FABRIC_API,"mod",runtime)).success,false);
    assert.equal((await removeModrinthInstall(root,"Lib","plugin",runtime)).success,false);
    const update = { ...other, versionId:"NewPlugin" };
    const plan = await previewFabricInstall(root, update, runtime);
    const resultUpdate = await updateModrinthInstall(root, { ...update, approvedPlan:plan.token }, runtime);
    assert.equal(resultUpdate.updated,true,resultUpdate.error);
    assert.equal((await removeModrinthInstall(root,"Dual","plugin",runtime)).success,true);
    assert.equal((await listModrinthInstalls(root,"mod")).length, 1);

    await fs.mkdir(path.join(root, "world"));
    await fs.writeFile(path.join(root, "world/level.dat"), "original");
    await fs.writeFile(path.join(root, "server.properties"), "online-mode=true");
    const builds = await cardboardCatalog();
    const current = builds.get(game)!;
    // The JAR accepts any API. The mod pins its current version through Modrinth alone,
    // while an installed plugin independently declares the next API incompatible.
    const future = { ...current.apis[0], versionId: "FutureApi", version: "0.171.0" };
    builds.set(game, { ...current, apis: [future, ...current.apis] });
    assert.equal(await applyCardboard(root, game, "25", "update"), false);
    builds.set(game, { ...current, apis: [future] });
    await assert.rejects(applyCardboard(root, game, "25", "update"), /Dual.*Requires Fabric API/);
    assert.deepEqual(await verifyCardboard(root, game, HYBRID_LAUNCHER), state);
    assert.equal((await removeModrinthInstall(root, "Dual", "mod", runtime)).success, true);
    await assert.rejects(applyCardboard(root, game, "25", "update"), /Lib.*incompatible with Fabric API/);
    assert.deepEqual(await verifyCardboard(root, game, HYBRID_LAUNCHER), state);
    const reinstall = await previewFabricInstall(root, req, runtime);
    assert.equal((await installModrinthProject(root, { ...req, approvedPlan: reinstall.token }, runtime)).success, true);

    const marker = await markRestorePending(root, temp, temp);
    await assert.rejects(applyCardboard(root, game, "25", "update"), /Unfinished server restore/);
    await clearPendingRestore(marker);
    builds.set(game, { ...current, card: { ...current.card, digest: "0".repeat(64) } });
    await assert.rejects(applyCardboard(root,game,"25","update"), /integrity/);
    assert.deepEqual(await verifyCardboard(root,game,HYBRID_LAUNCHER), state);
    const replacement = mod("cardboard",{ icommon:"*", minecraft:game },"26.4.4",common);
    const network = globalThis.fetch;
    globalThis.fetch = async raw => String(raw).startsWith("https://github.com/") ? binary(replacement) : network(raw);
    builds.set(game, { ...current, card: forkBuilds([release("26.4.4",replacement)]).get(game)! });
    let calls = 0;
    await assert.rejects(applyCardboard(root,game,"25","update",async () => {
      if (++calls === 2) throw new Error("disk failure");
    }), /disk failure/);
    assert.deepEqual(await verifyCardboard(root,game,HYBRID_LAUNCHER), state);
    await assertNoPendingRestore(root);
    await applyCardboard(root,game,"25","update");
    assert.equal((await verifyCardboard(root,game,HYBRID_LAUNCHER)).info.version,"26.4.4");
    const updateFetch = globalThis.fetch;
    globalThis.fetch = async raw => String(raw).endsWith("/server/jar")
      ? binary(jar("META-INF/MANIFEST.MF", "Repackaged launcher")) : updateFetch(raw);
    assert.equal(await applyCardboard(root,game,"25","update"), false);
    offline = true;
    await applyCardboard(root,game,"25","rollback");
    assert.deepEqual(await verifyCardboard(root,game,HYBRID_LAUNCHER), state);
    const zip = path.join(temp,"backup.zip");
    const stage = path.join(temp,"stage"), recovery = path.join(temp,"recovery");
    await fs.mkdir(stage);
    await fs.mkdir(recovery);
    await createBackupArchive(root,zip,"backups");
    await fs.writeFile(path.join(root,"world/level.dat"),"modified");
    await extractBackupArchive(zip,stage);
    await replaceServerFiles(root,stage,recovery,"backups");
    assert.deepEqual(await verifyCardboard(root,game,HYBRID_LAUNCHER),state);
    assert.equal(await fs.readFile(path.join(root,"world/level.dat"),"utf8"),"original");
    assert.equal(await fs.readFile(path.join(root,"server.properties"),"utf8"),"online-mode=true");
    assert.equal((await listModrinthInstalls(root,"mod")).length,1);
    assert.equal((await listModrinthInstalls(root,"plugin")).length,1);
    assert.equal((await removeModrinthInstall(root,"Dual","mod",runtime)).success,true);
  } finally {
    globalThis.fetch = oldFetch;
    await fs.rm(temp,{recursive:true,force:true});
  }
});
