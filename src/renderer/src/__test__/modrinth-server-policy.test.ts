// @vitest-environment node
import { afterEach, expect, test, vi } from "vitest";
import fs from "fs/promises";
import os from "os";
import path from "path";
import crypto from "crypto";
import AdmZip from "adm-zip";
import { supportsServer, serverEnvironmentLabel } from "@shared/modrinth-server-policy";
import { searchModrinthProjects, installModrinthProject, previewFabricInstall } from "../../../main/lib/modrinth";

afterEach(() => vi.unstubAllGlobals());

test("requires explicit server support; labels both environments correctly", () => {
  for (const side of ["required", "optional"]) expect(supportsServer(side)).toBe(true);
  for (const side of ["unsupported", "unknown", undefined, null, ""]) expect(supportsServer(side)).toBe(false);
  expect(serverEnvironmentLabel("required","optional")).toBe("Client & Server");
  expect(serverEnvironmentLabel("optional","required")).toBe("Client & Server");
  expect(serverEnvironmentLabel("unsupported","required")).toBe("Server");
});
test("search sends server-only facets and defensively rejects client-only and unknown results", async () => {
  const mock = vi.fn(async (url: string) => {
    const facets = JSON.parse(new URL(url).searchParams.get("facets")!);
    expect(facets).toContainEqual(["server_side:required","server_side:optional"]);
    expect(facets).toContainEqual(["categories:fabric"]);
    expect(facets).toContainEqual(["versions:26.4"]);
    return Response.json({total_hits:2,hits:[
      {project_id:"server",server_side:"required"},
      {project_id:"both",server_side:"optional"},
      {project_id:"client",server_side:"unsupported"},
      {project_id:"unknown",server_side:"unknown"},
      {project_id:"missing"}
    ]});
  });
  vi.stubGlobal("fetch",mock);
  const result = await searchModrinthProjects({query:"",projectType:"mod",loader:"fabric",gameVersion:"26.4"});
  expect(result.hits.map(hit=>hit.projectId)).toEqual(["server","both"]);
});
test("does not remove server restrictions when search fails", async () => {
  const mock = vi.fn(async () => new Response("bad facets",{status:400}));
  vi.stubGlobal("fetch",mock);
  await expect(searchModrinthProjects({query:"",projectType:"mod",loader:"fabric",gameVersion:"26.4"})).rejects.toThrow("400");
  expect(mock).toHaveBeenCalledOnce();
});
test("direct install and preview reject client-only mods before downloading", async () => {
  const mock = vi.fn(async (url: string) => {
    expect(url).toBe("https://api.modrinth.com/v2/project/ClientOnlyTest");
    return Response.json({title:"Client-only fixture",server_side:"unsupported"});
  });
  vi.stubGlobal("fetch",mock);
  const root = await fs.mkdtemp(path.join(os.tmpdir(),"catalyst-side-test-"));
  const request = {projectId:"ClientOnlyTest",projectType:"mod" as const,loader:"fabric",gameVersion:"26.4",versionId:"v1"};
  try {
    expect(await installModrinthProject(root,request)).toMatchObject({success:false,error:expect.stringContaining("Server support")});
    await expect(previewFabricInstall(root,request,{minecraft:"26.4",fabricloader:"0.20.1"})).rejects.toThrow("Server support");
    expect(await fs.readdir(root)).toEqual([]);
  } finally { await fs.rm(root,{recursive:true,force:true}); }
});
test("preview separates selected project from actual required dependencies", async () => {
  const jars = new Map<string, Buffer>();
  const bytes = (project: string) => {
    const previous = jars.get(project);
    if (previous) return previous;
    const zip = new AdmZip();
    zip.addFile("fabric.mod.json", Buffer.from(JSON.stringify({schemaVersion:1,id:project.toLowerCase(),version:"1",depends:project === "RootWithDep" ? {realdep:"*"} : {}})));
    const result = zip.toBuffer();
    jars.set(project,result);
    return result;
  };
  const version = (project: string,id: string,dependencies: unknown[] = []) => ({id,project_id:project,name:id,version_number:"1",version_type:"release",date_published:"2026-01-01",loaders:["fabric"],game_versions:["26.4"],files:[{filename:project+".jar",url:"https://cdn.modrinth.com/"+project,primary:true,size:bytes(project).length,hashes:{sha512:crypto.createHash("sha512").update(bytes(project)).digest("hex")}}],dependencies});
  const mock = vi.fn(async (raw: string) => {
    const url = new URL(raw);
    if (url.hostname === "cdn.modrinth.com") return new Response(new Uint8Array(bytes(url.pathname.slice(1))));
    const id = url.pathname.split("/")[3];
    if (url.pathname.endsWith("/version")) {
      return Response.json([id === "RootWithDep" ? version(id,"v1",[{project_id:"RealDep",dependency_type:"required"}]) : version(id,"v1")]);
    }
    return Response.json({title:id,server_side:"required"});
  });
  vi.stubGlobal("fetch",mock);
  const root = await fs.mkdtemp(path.join(os.tmpdir(),"catalyst-preview-test-"));
  const runtime = {minecraft:"26.4",fabricloader:"0.20.1"};
  const request = {projectType:"mod" as const,loader:"fabric",gameVersion:"26.4",versionId:"v1"};
  try {
    const single = await previewFabricInstall(root,{...request,projectId:"RootNoDep"},runtime);
    expect(single.selected.projectId).toBe("RootNoDep");
    expect(single.dependencies).toEqual([]);
    const multiple = await previewFabricInstall(root,{...request,projectId:"RootWithDep"},runtime);
    expect(multiple.selected.projectId).toBe("RootWithDep");
    expect(multiple.dependencies.map(dep=>dep.projectId)).toEqual(["RealDep"]);
    expect(await fs.readdir(root)).toEqual([".catalyst"]);
    expect(await fs.readdir(path.join(root,".catalyst"))).toEqual([]);
  } finally { await fs.rm(root,{recursive:true,force:true}); }
});
