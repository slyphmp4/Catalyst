// @vitest-environment node
import { afterEach, expect, test, vi } from "vitest";
import { recommendVelocityHeapMB, velocityJavaArgs, velocityJavaMajor, selectVelocityVersionOptions } from "@shared/velocity-policy";
import { parseServerVersions } from "../../../main/lib/server-version-catalog";
import { selectVelocityArtifact } from "../../../main/lib/velocity-download";
import { searchModrinthProjects, listModrinthVersions } from "../../../main/lib/modrinth";
afterEach(()=>vi.unstubAllGlobals());
test("Velocity versions are independent of Minecraft releases and stable versions sort first",()=>{
 expect(parseServerVersions("Velocity",{versions:{"4.0.0":["4.3.2-SNAPSHOT","4.3.1","4.3.0"],"3.0.0":["3.5.1","3.6.0-SNAPSHOT","garbage"]}})).toEqual(["4.3.1","4.3.0","3.5.1","4.3.2-SNAPSHOT","3.6.0-SNAPSHOT"]);
 expect(velocityJavaMajor("4.3.1")).toBe(25);
 expect(velocityJavaMajor("3.4.0")).toBe(21);
 expect(recommendVelocityHeapMB()).toBe(1024);
 expect(recommendVelocityHeapMB(1000)).toBe(2048);
 expect(velocityJavaArgs(1024,"velocity.jar")).not.toContain("nogui");
});
test("selects only stable/recommended release artifacts with official content-addressed URL",()=>{
 const hash="a".repeat(64),name="velocity-4.3.1-20.jar";
 const artifact={name,checksums:{sha256:hash},url:"https://fill-data.papermc.io/v1/objects/"+hash+"/"+name};
 const build=(id:number,channel:string,url=artifact.url)=>({id,channel,downloads:{"server:default":{...artifact,url}}});
 expect(selectVelocityArtifact("4.3.1",[build(22,"BETA"),build(20,"RECOMMENDED")])).toMatchObject({build:20,jarFile:"velocity.jar",hashes:{sha256:hash}});
 expect(()=>selectVelocityArtifact("4.3.1",[build(22,"BETA")])).toThrow("No suitable");
 expect(()=>selectVelocityArtifact("4.3.1",[build(20,"STABLE","https://example.com/velocity.jar")])).toThrow("Untrusted");
});
test("Velocity search never uses its proxy release as a Minecraft version or admits other platforms",async()=>{
 const fetcher=vi.fn(async (raw:string)=>{
  const facets=JSON.parse(new URL(raw).searchParams.get("facets")!);
  expect(facets).toContainEqual(["categories:velocity"]);
  expect(facets).toContainEqual(["project_type:plugin"]);
  expect(facets.flat().some((facet:string)=>facet.startsWith("versions:"))).toBe(false);
  return Response.json({total_hits:2,hits:[{project_id:"multi",categories:["paper","velocity"]},{project_id:"proxy",categories:["velocity"]},{project_id:"other",categories:["bungeecord","paper"]}]});
 });
 vi.stubGlobal("fetch",fetcher);
 expect((await searchModrinthProjects({query:"",projectType:"plugin",loader:"velocity",gameVersion:"4.3.1"})).hits.map(x=>x.projectId)).toEqual(["multi","proxy"]);
 fetcher.mockImplementation(async()=>new Response("bad facet",{status:400}));
 await expect(searchModrinthProjects({query:"",projectType:"plugin",loader:"velocity"})).rejects.toThrow("400");
 expect(fetcher).toHaveBeenCalledTimes(2);
});
test("version selection never falls back to Paper or BungeeCord builds",async()=>{
 const mock=vi.fn(async (raw:string)=>{
  const url=new URL(raw);
  expect(url.searchParams.get("loaders")).toBe('["velocity"]');
  expect(url.searchParams.has("game_versions")).toBe(false);
  return Response.json([{id:"a",loaders:["paper","velocity"],files:[]},{id:"b",loaders:["bungeecord"],files:[]}]);
 });
 vi.stubGlobal("fetch",mock);
 expect((await listModrinthVersions("VelocityFixture","velocity","4.3.1")).map(x=>x.id)).toEqual(["a"]);
 mock.mockImplementation(async()=>Response.json([]));
 expect(await listModrinthVersions("VelocityEmptyFixture","velocity")).toEqual([]);
 expect(mock).toHaveBeenCalledTimes(2);
});

test("snapshot visibility is opt-in and hiding a selected snapshot restores a release",()=>{
 const catalog=["4.3.1","4.3.0","4.3.2-SNAPSHOT","3.6.0-SNAPSHOT"];
 expect(selectVelocityVersionOptions(catalog,"")).toEqual({available:["4.3.1","4.3.0"],selected:"4.3.1"});
 expect(selectVelocityVersionOptions(catalog,"4.3.0",true)).toEqual({available:catalog,selected:"4.3.0"});
 expect(selectVelocityVersionOptions(catalog,"4.3.2-SNAPSHOT",true).selected).toBe("4.3.2-SNAPSHOT");
 expect(selectVelocityVersionOptions(catalog,"4.3.2-SNAPSHOT",false)).toEqual({available:["4.3.1","4.3.0"],selected:"4.3.1"});
 expect(selectVelocityVersionOptions(["4.3.2-SNAPSHOT"],"",false)).toEqual({available:[],selected:""});
 expect(selectVelocityVersionOptions(["4.3.2-SNAPSHOT"],"",true).selected).toBe("4.3.2-SNAPSHOT");
 expect(selectVelocityVersionOptions(catalog,"4.3.1",true).selected).toBe("4.3.1");
});
test("explicit snapshot selection downloads a development build without relaxing release rules",()=>{
 const hash="a".repeat(64),name="velocity-4.3.2-SNAPSHOT-57.jar";
 const artifact={name,checksums:{sha256:hash},url:"https://fill-data.papermc.io/v1/objects/"+hash+"/"+name};
 const builds=[{id:56,channel:"BETA",downloads:{"server:default":artifact}},{id:57,channel:"UNSTABLE",downloads:{"server:default":artifact}}];
 expect(selectVelocityArtifact("4.3.2-SNAPSHOT",builds)).toMatchObject({build:57,channel:"UNSTABLE"});
 expect(()=>selectVelocityArtifact("4.3.1",builds)).toThrow("No suitable");
});
