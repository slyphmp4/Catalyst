// @vitest-environment node
import {expect,test,vi} from "vitest";
import fs from "fs/promises";
import path from "path";
import os from "os";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { hasNgrokTunnel, startTrackedTunnel } from "../../../main/lib/ngrok-tunnels";
vi.mock("electron",()=>({app:{getPath:()=>"unused-electron-profile"}}));
import {buildPaperForwarding,unlinkPaperForwarding,changeVelocityNetwork,decorateNetworkRecords,validateNetworkStart,parseNetworkState} from "../../../main/lib/velocity-network";
import type {ServerRecord} from "@shared/types";
const secret="a".repeat(64);
const template='bind = "127.0.0.1:25577"\nonline-mode = true\nplayer-info-forwarding-mode = "MODERN"\nforwarding-secret-file = "forwarding.secret"\n[servers]\ntry = []\n[forced-hosts]\n[advanced]\ncompression-threshold = 256\n';
const record=(root:string,id:string,name:string,framework:string):ServerRecord=>({id,name,framework,version:framework==="Velocity"?"4.3.1":"26.4",ramMB:1024,status:"Offline",players:"0/20",createdAt:"2026-01-01",serverPath:path.join(root,id)});
test("changes only forwarding fields and restores standalone settings without losing unrelated changes",()=>{
 const originalProps="# example\nserver-port=25565\nserver-ip=\nonline-mode=true\nmotd=before\n";
 const originalPaper="proxies:\n  bungee-cord:\n    online-mode: true\n  velocity:\n    enabled: false\n    online-mode: false\n    secret: ''\nother:\n  enabled: true\n";
 const linked=buildPaperForwarding(originalProps,originalPaper,25566,secret,true);
 expect(linked.properties).toContain("server-ip=127.0.0.1");
 expect(linked.properties).toContain("online-mode=false");
 expect(linked.paper).toContain('secret: "'+secret+'"');
 expect(linked.paper).toContain("other:\n  enabled: true");
 const unlinked=unlinkPaperForwarding(linked.properties.replace("motd=before","motd=after"),linked.paper,linked.original);
 expect(unlinked.properties).toContain("motd=after");
 expect(unlinked.properties).toContain("online-mode=true");
 expect(unlinked.properties).toContain("server-port=25565");
 expect(unlinked.paper).toContain("enabled: false");
 expect(unlinked.paper).not.toContain(secret);
 expect(()=>buildPaperForwarding("online-mode=false\n",originalPaper,25566,secret,true)).toThrow("already in offline mode");
 expect(()=>buildPaperForwarding("online-mode true\n",originalPaper,25566,secret,true)).toThrow("Unsupported property");
 expect(()=>buildPaperForwarding("online\\u002dmode=false\n",originalPaper,25566,secret,true)).toThrow("escaped");
});
test("attaches, assigns distinct local ports, promotes lobby, detaches and decorates records",async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"catalyst-network-"));
 const proxy=record(root,"proxy","Proxy","Velocity"),a=record(root,"a","Lobby","Paper"),b=record(root,"b","Lobby","Purpur");
 // A previously shared Purpur server must link even when both legacy fields remain.
 b.useNgrok=true;
 b.ngrokUrl="expired.invalid:12345";
 const records=[proxy,a,b],file=path.join(root,"registry.json");
 try{
  for(const s of records)await fs.mkdir(s.serverPath);
  await fs.writeFile(path.join(proxy.serverPath,"velocity.toml"),template);
  await fs.writeFile(path.join(proxy.serverPath,"forwarding.secret"),secret);
  for(const s of [a,b])await fs.writeFile(path.join(s.serverPath,"server.properties"),"online-mode=true\nserver-port=25565\nmotd=original\n");
  const change=(type:"attach"|"detach"|"primary",backendId:string)=>changeVelocityNetwork(records,proxy.id,{type,backendId},()=>false,file);
  expect(await change("attach",a.id)).toEqual({success:true});
  expect(await change("attach",b.id)).toEqual({success:true});
  const decorated=await decorateNetworkRecords(records,file);
  const la=decorated.find(s=>s.id===a.id)?.proxyLink,lb=decorated.find(s=>s.id===b.id)?.proxyLink;
  expect(la?.primary).toBe(true);
  expect(lb?.primary).toBe(false);
  expect(la?.port).not.toBe(lb?.port);
  expect(la?.alias).not.toBe(lb?.alias);
  await expect(validateNetworkStart(a,records,file)).resolves.toBeUndefined();
  await expect(validateNetworkStart(proxy,records,file)).resolves.toBeUndefined();
  expect(await change("primary",b.id)).toEqual({success:true});
  expect((await decorateNetworkRecords(records,file)).find(s=>s.id===b.id)?.proxyLink?.primary).toBe(true);
  expect(await change("attach",a.id)).toMatchObject({success:false});
  expect(await change("detach",a.id)).toEqual({success:true});
  expect((await decorateNetworkRecords(records,file)).find(s=>s.id===a.id)?.proxyLink).toBeUndefined();
  expect(await fs.readFile(path.join(a.serverPath,"server.properties"),"utf8")).toContain("online-mode=true");
  await expect(validateNetworkStart(b,records,file)).resolves.toBeUndefined();
  expect(await change("detach",b.id)).toEqual({success:true});
  expect(parseNetworkState(await fs.readFile(file,"utf8")).networks).toEqual([]);
  expect(await fs.readFile(path.join(proxy.serverPath,"velocity.toml"),"utf8")).toContain("try = []");
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test("does not rewrite external routes or mutate a running server; journal blocks startup",async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"catalyst-network-safe-"));
 const proxy=record(root,"proxy","Proxy","Velocity"),backend=record(root,"a","Lobby","Paper");
 const records=[proxy,backend],file=path.join(root,"registry.json");
 try{
  for(const s of records)await fs.mkdir(s.serverPath);
  const cfg=path.join(proxy.serverPath,"velocity.toml");
  const manual=template.replace("try = []",'external = "127.0.0.1:25000"\ntry = ["external"]');
  await fs.writeFile(cfg,manual);
  await fs.writeFile(path.join(proxy.serverPath,"forwarding.secret"),secret);
  const request={type:"attach" as const,backendId:backend.id};
  expect(await changeVelocityNetwork(records,proxy.id,request,()=>true,file)).toMatchObject({success:false,error:expect.stringContaining("Stop")});
  expect(await changeVelocityNetwork(records,proxy.id,request,()=>false,file)).toMatchObject({success:false,error:expect.stringContaining("outside Catalyst")});
  expect(await fs.readFile(cfg,"utf8")).toBe(manual);
  await expect(fs.stat(path.join(backend.serverPath,"server.properties"))).rejects.toMatchObject({code:"ENOENT"});
  await fs.writeFile(file+".pending","unfinished");
  await expect(validateNetworkStart(backend,records,file)).rejects.toThrow("Unfinished proxy network");
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test("requires explicit consent and confirmed ngrok exit before linking a stopped Purpur server", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "catalyst-ngrok-"));
  const proxy = record(root, "proxy", "Proxy", "Velocity");
  const server = record(root, "backend", "Vanilla", "Purpur");
  const file = path.join(root, "registry.json");
  const config = path.join(proxy.serverPath, "velocity.toml");
  const child = Object.assign(new EventEmitter(), { kill: vi.fn(() => false) });
  const attach = (stopTunnel = false, busy = false) => changeVelocityNetwork(
    [proxy, server], proxy.id, { type: "attach", backendId: server.id, stopTunnel }, () => busy, file
  );
  try {
    await Promise.all([proxy,server].map(s => fs.mkdir(s.serverPath)));
    await fs.writeFile(config, template);
    await fs.writeFile(path.join(proxy.serverPath,"forwarding.secret"), secret);
    // The pending tunnel has no URL or saved settings yet.
    const starting = startTrackedTunnel(server.id, 25565, async () => () => child as unknown as ChildProcess);
    expect(await attach()).toMatchObject({success:false,code:"BACKEND_TUNNEL_ACTIVE"});
    expect(await attach(true,true)).toMatchObject({success:false});
    expect(child.kill).not.toHaveBeenCalled();
    expect(await attach(true)).toMatchObject({success:false,code:"BACKEND_TUNNEL_ACTIVE"});
    expect(hasNgrokTunnel(server.id)).toBe(true);
    let signal!: () => void;
    const requested = new Promise<void>(resolve => { signal = resolve; });
    child.kill.mockImplementation(() => { signal(); return true; });
    const retry = attach(true);
    await requested;
    expect(await fs.readFile(config, "utf8")).toBe(template);
    await expect(fs.stat(file)).rejects.toMatchObject({code:"ENOENT"});
    expect(await attach()).toMatchObject({success:false,error:expect.stringContaining("in progress")});
    child.emit("close");
    expect(await retry).toEqual({success:true});
    expect((await starting).success).toBe(false);
    await validateNetworkStart(server, [proxy,server], file);
  } finally {
    child.emit("close");
    await fs.rm(root, {recursive:true,force:true});
  }
});
