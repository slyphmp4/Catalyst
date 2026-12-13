// @vitest-environment node
import { describe, expect, test, vi } from "vitest";
import { createFabricLoaderService, fabricVersionsFromJar, parseFabricVersions, selectFabricVersion } from "../../../main/lib/fabric-loader-service";

const loaders = [
  { loader: { version: "0.21.0-beta.1", stable: false } },
  { loader: { version: "0.20.1", stable: true } },
  { loader: { version: "0.19.5", stable: true } },
];
const installers = [{ version: "1.1.2", stable: true }];
const json = (value: unknown) => new Response(JSON.stringify(value));

describe("Fabric Loader metadata", () => {
  test("recovers only recognized legacy launcher filenames for the matching game", () => {
    expect(fabricVersionsFromJar("26.4", "fabric-server-mc.26.4-loader.0.19.5-launcher.1.1.2.jar")).toEqual({ fabricLoaderVersion: "0.19.5", fabricInstallerVersion: "1.1.2" });
    expect(fabricVersionsFromJar("1.21.1", "fabric-server-mc.26.4-loader.0.19.5-launcher.1.1.2.jar")).toBeUndefined();
    expect(fabricVersionsFromJar("26.4", "server.jar")).toBeUndefined();
    expect(fabricVersionsFromJar("26.4", "fabric-server-mc.26.4-loader.0.19.5%bad-launcher.1.1.2.jar")).toBeUndefined();
  });
  test("selects latest, stable, pinned and historical builds without silently substituting", () => {
    const versions = parseFabricVersions(loaders, true);
    expect(selectFabricVersion(versions, "latest")).toBe("0.21.0-beta.1");
    expect(selectFabricVersion(versions, "stable")).toBe("0.20.1");
    expect(selectFabricVersion(versions, "0.19.5")).toBe("0.19.5");
    expect(selectFabricVersion(parseFabricVersions([{ version: "0.4.2+build.132", stable: true }], false), "stable")).toBe("0.4.2+build.132");
    expect(() => selectFabricVersion(versions, "0.1.0")).toThrow("unavailable");
    expect(() => selectFabricVersion(versions, "../other")).toThrow("Invalid");
    expect(() => selectFabricVersion(versions.slice(0, 1), "stable")).toThrow("unavailable");
  });

  test("rejects malformed or contradictory metadata", () => {
    expect(() => parseFabricVersions([], true)).toThrow();
    expect(() => parseFabricVersions([{ loader: { version: "../../bad", stable: true } }], true)).toThrow();
    expect(() => parseFabricVersions([{ version: "1.1.2", stable: "true" }], false)).toThrow();
    expect(() => parseFabricVersions([{ version: "1.1.2", stable: true }, { version: "1.1.2", stable: false }], false)).toThrow();
  });

  test("uses the game-specific catalog and stable installer for the exact download", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) =>
      String(url).endsWith("/installer") ? json(installers) : json(loaders));
    const service = createFabricLoaderService(fetcher);
    expect(await service.resolve("26.4", "0.19.5")).toEqual({
      url: "https://meta.fabricmc.net/v2/versions/loader/26.4/0.19.5/1.1.2/server/jar",
      filename: "fabric-server-mc.26.4-loader.0.19.5-launcher.1.1.2.jar",
      jarFile: "fabric-server-mc.26.4-loader.0.19.5-launcher.1.1.2.jar",
      loaderVersion: "0.19.5", installerVersion: "1.1.2",
    });
    expect(fetcher.mock.calls.map(call => String(call[0]))).toEqual([
      "https://meta.fabricmc.net/v2/versions/loader/26.4",
      "https://meta.fabricmc.net/v2/versions/installer",
    ]);
    await expect(service.resolve("26.4", "0.0.1")).rejects.toThrow("unavailable");
    await expect(service.list("../bad")).rejects.toThrow("Invalid");
  });

  test("coalesces reads, isolates games, protects cache from mutation and refuses stale installs", async () => {
    let now = 0;
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(loaders));
    const service = createFabricLoaderService(fetcher, () => now);
    const [a, b] = await Promise.all([service.list("26.4"), service.list("26.4")]);
    a.versions[0].version = "9.9.9";
    expect(b.versions[0].version).toBe("0.21.0-beta.1");
    expect((await service.list("26.4")).versions[0].version).toBe("0.21.0-beta.1");
    expect(fetcher).toHaveBeenCalledTimes(1);
    await service.list("1.21.1");
    expect(fetcher).toHaveBeenCalledTimes(2);
    now = 300001;
    fetcher.mockRejectedValue(new Error("offline"));
    expect((await service.list("26.4")).stale).toBe(true);
    await expect(service.resolve("26.4")).rejects.toThrow("stale");
    await expect(service.list("26.3")).rejects.toThrow("offline");
  });
});
