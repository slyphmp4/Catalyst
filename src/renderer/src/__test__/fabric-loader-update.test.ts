// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { applyFabricLauncher, assertNoUnverifiedMods, fetchFabricLauncher } from "../../../main/lib/fabric-loader-update";
import { assertNoPendingRestore } from "../../../main/lib/restore-guard";

let root: string;
let parent: string;
const oldJar = "old.jar";
const newJar = "new.jar";
const bytes = Buffer.from("PK\u0003\u0004fake test fixture bytes");
beforeEach(async () => {
  parent = await fs.mkdtemp(path.join(os.tmpdir(), "catalyst-loader-test-"));
  root = path.join(parent, "server");
  await fs.mkdir(root);
  await fs.writeFile(path.join(root, oldJar), "old");
  await fs.writeFile(path.join(root, "start.bat"), "old script");
  await fs.mkdir(path.join(root, "world"));
  await fs.writeFile(path.join(root, "world", "level.dat"), "world");
});
afterEach(async () => { await fs.rm(parent, { recursive: true, force: true }); });
const args = () => ({
  root, oldJar, launcher: { url: "https://meta.fabricmc.net/v2/versions/loader/26.4/0.1.0/1.1.2/server/jar", jarFile: newJar },
  oldScript: "old script", newScript: "new script",
  persist: vi.fn(async () => {}), rollbackMetadata: vi.fn(async () => {}), download: vi.fn(async () => bytes),
});
describe("Fabric launcher update", () => {
  test("preserves world and previous launcher, updates script and metadata", async () => {
    const tx = args();
    await applyFabricLauncher(tx);
    expect(await fs.readFile(path.join(root, oldJar), "utf8")).toBe("old");
    expect(await fs.readFile(path.join(root, newJar))).toEqual(bytes);
    expect(await fs.readFile(path.join(root, "start.bat"), "utf8")).toBe("new script");
    expect(await fs.readFile(path.join(root, "world", "level.dat"), "utf8")).toBe("world");
    expect(tx.persist).toHaveBeenCalledOnce();
    await expect(assertNoPendingRestore(root)).resolves.toBeUndefined();
  });
  test("rolls back after a failed metadata write", async () => {
    const tx = args();
    tx.persist.mockRejectedValue(new Error("disk full"));
    await expect(applyFabricLauncher(tx)).rejects.toThrow("disk full");
    expect(tx.rollbackMetadata).toHaveBeenCalledOnce();
    expect(await fs.readFile(path.join(root, "start.bat"), "utf8")).toBe("old script");
    await expect(fs.stat(path.join(root, newJar))).rejects.toThrow();
    await expect(assertNoPendingRestore(root)).resolves.toBeUndefined();
  });
  test("keeps recovery data and blocks startup if rollback fails", async () => {
    const tx = args();
    tx.persist.mockRejectedValue(new Error("write failed"));
    tx.rollbackMetadata.mockRejectedValue(new Error("rollback failed"));
    await expect(applyFabricLauncher(tx)).rejects.toThrow("rollback incomplete");
    await expect(assertNoPendingRestore(root)).rejects.toThrow();
    expect((await fs.readdir(root)).some(name => name.startsWith(".catalyst-fabric-update-"))).toBe(true);
  });
  test("does not overwrite a colliding launcher or a custom script", async () => {
    const tx = args();
    await fs.writeFile(path.join(root, newJar), "unrelated");
    await expect(applyFabricLauncher(tx)).rejects.toThrow("refusing to overwrite");
    expect(await fs.readFile(path.join(root, newJar), "utf8")).toBe("unrelated");
    await fs.writeFile(path.join(root, "start.bat"), "custom");
    await expect(applyFabricLauncher(tx)).rejects.toThrow("Custom start.bat");
  });
  test("reuses identical previously installed launcher and retains it on rollback", async () => {
    const tx = args();
    await fs.writeFile(path.join(root, newJar), bytes);
    tx.persist.mockRejectedValue(new Error("write failed"));
    await expect(applyFabricLauncher(tx)).rejects.toThrow("write failed");
    expect(await fs.readFile(path.join(root, newJar))).toEqual(bytes);
  });
  test("blocks unknown mods and untrusted or non-JAR responses", async () => {
    await expect(assertNoUnverifiedMods(root)).resolves.toBeUndefined();
    await fs.mkdir(path.join(root, "mods"));
    await fs.writeFile(path.join(root, "mods", "mod.jar.disabled"), "disabled");
    await expect(assertNoUnverifiedMods(root)).resolves.toBeUndefined();
    await fs.writeFile(path.join(root, "mods", "mod.jar"), "enabled");
    await expect(assertNoUnverifiedMods(root)).rejects.toThrow("compatibility");
    const fake = vi.fn<typeof fetch>().mockResolvedValue(new Response("not a jar"));
    await expect(fetchFabricLauncher("https://example.com/server/jar", fake)).rejects.toThrow("Untrusted");
    await expect(fetchFabricLauncher(args().launcher.url, fake)).rejects.toThrow("Invalid");
  });
});
