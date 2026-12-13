// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import fs from "fs/promises";
import os from "os";
import path from "path";
import AdmZip from "adm-zip";
import { matchesFabricVersion } from "../../../main/lib/fabric-version-predicate";
import { assertFabricModCompatibility, parseFabricMetadata } from "../../../main/lib/fabric-mod-compatibility";
let root: string;
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), "catalyst-fabric-mod-")); await fs.mkdir(path.join(root,"mods")); });
afterEach(async () => { await fs.rm(root, { recursive:true, force:true }); });
function jar(metadata: Record<string, unknown>, nested: Record<string, Buffer> = {}) {
  const zip = new AdmZip();
  zip.addFile("fabric.mod.json", Buffer.from(JSON.stringify({schemaVersion:1, version:"1.0", ...metadata})));
  for (const [name, bytes] of Object.entries(nested)) zip.addFile(name, bytes);
  return zip.toBuffer();
}
async function write(name: string, bytes: Buffer) { await fs.writeFile(path.join(root,"mods",name),bytes); }
const runtime = { minecraft:"26.4", fabricloader:"0.20.1", java:"25" };
describe("Fabric version predicates", () => {
  test("supports Fabric numeric padding, build metadata, prereleases, ranges and aliases", () => {
    expect(matchesFabricVersion("26.4.0","26.4")).toBe(true);
    expect(matchesFabricVersion("0.20.1+build.2",">=0.20 <0.21")).toBe(true);
    expect(matchesFabricVersion("0.20.1-beta.2","<0.20.1")).toBe(true);
    expect(matchesFabricVersion("0.20.1-beta.10",">0.20.1-beta.2")).toBe(true);
    expect(matchesFabricVersion("0.20.1",["0.19.x","~0.20.0"])).toBe(true);
    expect(matchesFabricVersion("26.4","^26.2")).toBe(true);
    expect(matchesFabricVersion("0.21.0","0.20.x")).toBe(false);
    expect(matchesFabricVersion("buildhash","buildhash")).toBe(true);
    expect(() => matchesFabricVersion("0.20.1",["*","1 || 2"])).toThrow("Unsupported");
  });
});
describe("Fabric JAR compatibility", () => {
  test("validates the future mod set with staged replacements and dependencies, without touching live files", async () => {
    await write("main.jar",jar({id:"mainmod",depends:{library:">=2"}}));
    await write("library.jar",jar({id:"library",version:"1"}));
    const dir = path.join(root,".catalyst","addon-transaction-test");
    await fs.mkdir(dir,{recursive:true});
    const staged = path.join(dir,"download-0");
    await fs.writeFile(staged,jar({id:"library",version:"2"}));
    const previous = path.join(root,"mods","library.jar");
    const changes = [{previous,target:previous,staged}];
    const before = await fs.readFile(previous);
    await expect(assertFabricModCompatibility(root,runtime)).rejects.toThrow("library");
    expect(await assertFabricModCompatibility(root,runtime,changes)).toEqual([]);
    expect(await fs.readFile(previous)).toEqual(before);
    await fs.writeFile(staged,jar({id:"library",version:"2",depends:{fabricloader:">=0.30"}}));
    await expect(assertFabricModCompatibility(root,runtime,changes)).rejects.toThrow("fabricloader");
    expect(await fs.readFile(previous)).toEqual(before);
  });
  test("validates manual JARs, nested dependencies, aliases and warnings", async () => {
    const nested = jar({id:"library",provides:["library_alias"],version:"2.1"});
    await write("main.jar",jar({id:"mainmod",depends:{fabricloader:">=0.20",minecraft:"26.4",java:">=25",library_alias:"2.x"},
      conflicts:{library:"*"},jars:[{file:"META-INF/jars/library.jar"}]}, {"META-INF/jars/library.jar":nested}));
    await write("client.jar",jar({id:"clientmod",environment:"client",depends:{missing:"*"}}));
    expect(await assertFabricModCompatibility(root,runtime)).toEqual(['mainmod conflicts library "*"']);
    await expect(assertFabricModCompatibility(root,{...runtime,fabricloader:"0.19.5"})).rejects.toThrow("fabricloader");
  });
  test("rejects hard conflicts, missing mods and ambiguous duplicate IDs", async () => {
    await write("a.jar",jar({id:"mainmod",breaks:{library:"*"}}));
    await write("b.jar",jar({id:"library"}));
    await expect(assertFabricModCompatibility(root,runtime)).rejects.toThrow("breaks");
    await write("a.jar",jar({id:"mainmod",depends:{missing:"*"}}));
    await expect(assertFabricModCompatibility(root,runtime)).rejects.toThrow("missing");
    await write("b.jar",jar({id:"mainmod"}));
    await expect(assertFabricModCompatibility(root,runtime)).rejects.toThrow("Ambiguous");
  });
  test("blocks unknown archives, missing nested JARs and dependency overrides", async () => {
    await write("a.jar",Buffer.from("not zip"));
    await expect(assertFabricModCompatibility(root,runtime)).rejects.toThrow();
    await write("a.jar",jar({id:"mainmod",jars:[{file:"nested.jar"}]}));
    await expect(assertFabricModCompatibility(root,runtime)).rejects.toThrow("Missing nested");
    await fs.mkdir(path.join(root,"config"));
    await fs.writeFile(path.join(root,"config","fabric_loader_dependencies.json"),"{}");
    await expect(assertFabricModCompatibility(root,runtime)).rejects.toThrow("overrides");
    expect(() => parseFabricMetadata({schemaVersion:1,id:"mainmod",version:"1",jars:[{file:"../bad.jar"}]})).toThrow("Unsafe");
  });
  test("deduplicates byte-identical nested JARs and blocks unknown Java constraints", async () => {
    const nested = jar({id:"library",version:"2.1"});
    for (const id of ["firstmod","secondmod"]) await write(id+".jar",jar({id,jars:[{file:"nested.jar"}],depends:{library:"*",java:">=25"}},{"nested.jar":nested}));
    expect(await assertFabricModCompatibility(root,runtime)).toEqual([]);
    await expect(assertFabricModCompatibility(root,{...runtime,java:undefined})).rejects.toThrow("custom Java");
  });
});
