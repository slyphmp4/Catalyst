// @vitest-environment node
import { expect,test,vi } from "vitest";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { spawn, type ChildProcess } from "child_process";
import crypto from "crypto";
import { changeVelocityNetwork, decorateNetworkRecords,validateNetworkStart } from "../../../main/lib/velocity-network";
import type {ServerRecord} from "@shared/types";
import { isMinecraftReadyLine } from "../../../main/lib/startup-policy";
import {listVelocityProperties,applyVelocityPropertyEdits} from "../../../main/lib/velocity-properties";
import net from "net";
vi.mock("electron",()=>({app:{getPath:()=>"unused-electron-profile"}}));
import { installManagedJavaRuntime } from "../../../main/lib/java-manager";
import { listServerVersions } from "../../../main/lib/server-version-catalog";
import { resolveVelocityDownload,downloadVelocityArtifact } from "../../../main/lib/velocity-download";
import { initializeVelocityConfig,readVelocityConnection,selectVelocityPort } from "../../../main/lib/velocity-config";
import { isVelocityListeningLine,isVelocityReadyLine } from "../../../main/lib/startup-policy";
import { velocityJavaArgs,velocityJavaMajor,parseVelocityPlayerCount } from "@shared/velocity-policy";
import { searchModrinthProjects,listModrinthVersions,installModrinthProject,removeModrinthInstall } from "../../../main/lib/modrinth";

const live=process.env.CATALYST_VELOCITY_LIVE_TEST==="1";
function delay(ms:number) { return new Promise<void>(resolve=>setTimeout(resolve,ms)); }
async function until(predicate:()=>boolean,ms:number,log:()=>string) {
 const end=Date.now()+ms;
 while (Date.now()<end) {if(predicate())return;await delay(100);}
 throw new Error("Timed out: "+log().slice(-8000));
}
async function canConnect(port:number) {
 return new Promise<boolean>(resolve=>{
   const socket=net.createConnection({host:"127.0.0.1",port});
   socket.setTimeout(3000);
   socket.once("connect",()=>{socket.destroy();resolve(true);});
   socket.once("error",()=>{socket.destroy();resolve(false);});
   socket.once("timeout",()=>{socket.destroy();resolve(false);});
 });
}

test.skipIf(!live)("real official Velocity artifact, local startup, glist, shutdown and real Velocity plugin",async()=>{
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),"catalyst-velocity-live-"));
 let child:ChildProcess|undefined;
 let exited=false;
 let code:number|null=null;
 let output="";
 try {
  const root=path.join(temp,"proxy");
  await fs.mkdir(root);
  const catalog=await listServerVersions("Velocity");
  const version=catalog.versions.find(v=>!v.endsWith("-SNAPSHOT"));
  if(!version)throw new Error("No stable Velocity release");
  const artifact=await resolveVelocityDownload(version);
  const jar=path.join(root,"velocity.jar");
  await downloadVelocityArtifact(artifact,jar);
  const port=await selectVelocityPort(new Set());
  await initializeVelocityConfig(root,jar,port);
  const configFile=path.join(root,"velocity.toml");
  const originalConfig=await fs.readFile(configFile,"utf8");
  const props=listVelocityProperties(originalConfig,false);
  expect(props.find(p=>p.key==="motd")?.kind).toBe("string");
  expect(props.find(p=>p.key==="advanced.connection-timeout")?.kind).toBe("integer");
  const editedConfig=applyVelocityPropertyEdits(originalConfig,[{key:"motd",value:"Catalyst integration test #1"},{key:"show-max-players",value:"100"}],false);
  await fs.writeFile(configFile,editedConfig);
  expect(await readVelocityConnection(root)).toMatchObject({host:"127.0.0.1",port});
  const java=await installManagedJavaRuntime(velocityJavaMajor(version),path.join(temp,"runtimes"),()=>{});
  child=spawn(java,velocityJavaArgs(1024,"velocity.jar"),{cwd:root,stdio:["pipe","pipe","pipe"],windowsHide:true,env:{...process.env}});
  let error="";
  child.on("error",e=>{error=e.message;});
  child.once("close",c=>{exited=true;code=c;});
  child.stdout?.on("data",b=>{output+=String(b);});
  child.stderr?.on("data",b=>{output+=String(b);});
  await until(()=>output.split(/\r?\n/).some(isVelocityListeningLine)&&output.split(/\r?\n/).some(isVelocityReadyLine)||exited||!!error,120000,()=>output+error);
  expect(error).toBe("");
  expect(exited,output).toBe(false);
  expect(await canConnect(port)).toBe(true);
  child.stdin?.write("glist\n");
  await until(()=>output.split(/\r?\n/).some(line=>parseVelocityPlayerCount(line)===0)||exited,15000,()=>output);
  expect(output.split(/\r?\n/).some(line=>parseVelocityPlayerCount(line)===0),output).toBe(true);
  child.stdin?.write("shutdown\n");
  await until(()=>exited,20000,()=>output);
  expect(code,output).toBe(0);
  expect(await canConnect(port)).toBe(false);
  console.log("Verified real Velocity",version,"build",artifact.build,"local boot, player count and graceful shutdown");
  const results=await searchModrinthProjects({query:"LuckPerms",projectType:"plugin",loader:"velocity"});
  expect(results.hits.length).toBeGreaterThan(0);
  expect(results.hits.every(hit=>hit.categories?.includes("velocity"))).toBe(true);
  const project=results.hits.find(hit=>hit.slug==="luckperms");
  if(!project)throw new Error("LuckPerms Velocity project not found");
  const versions=await listModrinthVersions(project.projectId,"velocity");
  expect(versions.length).toBeGreaterThan(0);
  expect(versions.every(v=>v.loaders.includes("velocity"))).toBe(true);
  const chosen=versions.find(v=>v.versionType==="release")??versions[0];
  const installed=await installModrinthProject(root,{projectId:project.projectId,projectType:"plugin",loader:"velocity",versionId:chosen.id,title:project.title});
  expect(installed.success,installed.error).toBe(true);
  expect(installed.entry?.loader).toBe("velocity");
  expect((await fs.stat(path.join(root,"plugins",installed.entry!.fileName))).isFile()).toBe(true);
  const removed=await removeModrinthInstall(root,project.projectId);
  expect(removed.success,removed.error).toBe(true);
  console.log("Verified actual Velocity plugin download, descriptor and removal");
 } finally {
  if(child&&!exited) {child.kill("SIGKILL");await until(()=>exited,10000,()=>output).catch(()=>{});}
  await fs.rm(temp,{recursive:true,force:true});
 }
},900000);

async function downloadBackend(framework: "Paper" | "Purpur") {
  if (framework === "Purpur") {
    // Pin the archived build after verifying it against the official 1.21.1 metadata.
    const response = await fetch("https://api.purpurmc.org/v2/purpur/1.21.1/2329/download", {
      headers: { "User-Agent": "Catalyst (https://github.com/slyphmp4/catalyst)" },
      redirect: "error", signal: AbortSignal.timeout(120000)
    });
    expect(response.ok, "Purpur download returned " + response.status).toBe(true);
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(crypto.createHash("sha256").update(bytes).digest("hex"))
      .toBe("30403cf54f981f16e1403f172645e82d3e4a59ad6c9f1d8e98df99edb1f8ae4c");
    return bytes;
  }
  const res=await fetch("https://fill.papermc.io/v3/projects/paper/versions/1.21.1/builds",{headers:{"User-Agent":"Catalyst (https://github.com/slyphmp4/catalyst)"},signal:AbortSignal.timeout(30000)});
  expect(res.ok).toBe(true);
  const builds=await res.json() as Array<{id:number;channel:string;downloads:{"server:default"?:{url:string;checksums:{sha256:string}}}}>;
  const download=builds.filter(b=>b.channel==="STABLE"||b.channel==="RECOMMENDED").sort((a,b)=>b.id-a.id).find(b=>b.downloads["server:default"])?.downloads["server:default"];
  if(!download)throw new Error("No stable Paper fixture");
  const response=await fetch(download.url,{redirect:"error",signal:AbortSignal.timeout(120000)});
  expect(response.ok).toBe(true);
  const bytes=Buffer.from(await response.arrayBuffer());
  expect(crypto.createHash("sha256").update(bytes).digest("hex")).toBe(download.checksums.sha256);
  return bytes;
}

for (const framework of ["Paper", "Purpur"] as const) {
test.skipIf(!live)("real " + framework + " and Velocity boot with Catalyst-managed secure routing",async()=>{
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),"catalyst-network-live-"));
 const processes:Array<{child:ChildProcess;closed:boolean;output:string;code:number|null}>=[];
 const start=(java:string,args:string[],cwd:string)=>{
  const child=spawn(java,args,{cwd,stdio:["pipe","pipe","pipe"],windowsHide:true});
  const state={child,closed:false,output:"",code:null as number|null};
  child.stdout?.on("data",b=>{state.output+=String(b)});
  child.stderr?.on("data",b=>{state.output+=String(b)});
  child.on("error",e=>{state.output+=e.message});
  child.once("close",c=>{state.closed=true;state.code=c});
  processes.push(state);return state;
 };
 try{
  const catalog=await listServerVersions("Velocity"),version=catalog.versions.find(v=>!v.endsWith("-SNAPSHOT"));
  if(!version)throw new Error("No stable Velocity release");
  const mk=(id:string,framework:string,ver:string):ServerRecord=>({id,name:id,framework,version:ver,ramMB:1024,status:"Offline",players:"0/20",createdAt:"2026-01-01",serverPath:path.join(temp,id)});
  const proxy=mk("proxy","Velocity",version),backend=mk("lobby",framework,"1.21.1"),records=[proxy,backend],registry=path.join(temp,"network.json");
  await fs.mkdir(proxy.serverPath);await fs.mkdir(backend.serverPath);
  const artifact=await resolveVelocityDownload(version),jar=path.join(proxy.serverPath,"velocity.jar");
  await downloadVelocityArtifact(artifact,jar);
  const port=await selectVelocityPort(new Set());
  await initializeVelocityConfig(proxy.serverPath,jar,port);
  const bytes = await downloadBackend(framework);
  await fs.writeFile(path.join(backend.serverPath,"server.jar"),bytes);
  await fs.writeFile(path.join(backend.serverPath,"eula.txt"),"eula=true\n");
  const runtime = path.join(temp, "runtimes");
  const java21 = await installManagedJavaRuntime(21, runtime, () => {});
  const gameArgs = ["-Xms512M", "-Xmx1536M", "-jar", "server.jar", "nogui"];
  const standalonePort = await selectVelocityPort(new Set([port]));
  const properties = path.join(backend.serverPath, "server.properties");
  await fs.writeFile(properties, "online-mode=true\nserver-ip=127.0.0.1\nserver-port=" + standalonePort +
    "\nview-distance=3\nsimulation-distance=3\nlevel-type=minecraft:flat\n");
  // Exercise an existing Purpur world as well as a fresh, never-started Paper server.
  if (framework === "Purpur") {
    const initial = start(java21, gameArgs, backend.serverPath);
    await until(() => initial.output.split(/\r?\n/).some(isMinecraftReadyLine) || initial.closed, 240000, () => initial.output);
    expect(initial.closed, initial.output).toBe(false);
    expect(await canConnect(standalonePort)).toBe(true);
    initial.child.stdin?.write("stop\n");
    await until(() => initial.closed, 60000, () => initial.output);
    expect(initial.code, initial.output).toBe(0);
    expect(await canConnect(standalonePort)).toBe(false);
    expect((await fs.stat(path.join(backend.serverPath, "config", "paper-global.yml"))).isFile()).toBe(true);
  }
  // Legacy preferences and an expired URL must not block an offline attach.
  backend.useNgrok=true;
  backend.ngrokUrl="expired.invalid:12345";
  const linked=await changeVelocityNetwork(records,proxy.id,{type:"attach",backendId:backend.id},()=>false,registry);
  expect(linked.success,linked.error).toBe(true);
  const link=(await decorateNetworkRecords(records,registry)).find(s=>s.id===backend.id)?.proxyLink;
  expect(link?.primary).toBe(true);
  const game=start(java21,gameArgs,backend.serverPath);
  await until(()=>game.output.split(/\r?\n/).some(isMinecraftReadyLine)||game.closed,240000,()=>game.output);
  expect(game.closed,game.output).toBe(false);
  expect(await canConnect(link!.port)).toBe(true);
  // Check again after Paper has migrated/populated its actual config files.
  await validateNetworkStart(backend,records,registry);
  const proxyJava=velocityJavaMajor(version)===21?java21:await installManagedJavaRuntime(velocityJavaMajor(version),runtime,()=>{});
  const velocity=start(proxyJava,velocityJavaArgs(1024,"velocity.jar"),proxy.serverPath);
  await until(()=>velocity.output.split(/\r?\n/).some(isVelocityListeningLine)&&velocity.output.split(/\r?\n/).some(isVelocityReadyLine)||velocity.closed,120000,()=>velocity.output);
  expect(velocity.closed,velocity.output).toBe(false);
  expect(await canConnect(port)).toBe(true);
  expect(await fs.readFile(path.join(proxy.serverPath,"velocity.toml"),"utf8")).toContain('try = ["lobby"]');
  velocity.child.stdin?.write("shutdown\n");await until(()=>velocity.closed,20000,()=>velocity.output);
  expect(velocity.code,velocity.output).toBe(0);
  game.child.stdin?.write("stop\n");await until(()=>game.closed,60000,()=>game.output);
  expect(game.code,game.output).toBe(0);
  const detached=await changeVelocityNetwork(records,proxy.id,{type:"detach",backendId:backend.id},()=>false,registry);
  expect(detached.success,detached.error).toBe(true);
  const restored = await fs.readFile(properties, "utf8");
  expect(restored).toContain("online-mode=true");
  expect(restored).toContain("server-port=" + standalonePort);
  console.log("Verified real " + framework + " boot, managed Velocity routing and safe detachment. Player login was not tested.");
 }finally{
  for(const p of processes.reverse())if(!p.closed){p.child.kill("SIGKILL");await until(()=>p.closed,10000,()=>p.output).catch(()=>{})}
  await fs.rm(temp,{recursive:true,force:true});
 }
},900000);
}
