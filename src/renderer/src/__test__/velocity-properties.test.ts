// @vitest-environment node
import {expect,test,vi} from "vitest";
import fs from "fs/promises";
import path from "path";
import os from "os";
const profile=vi.hoisted(()=>({root:""}));
vi.mock("electron",()=>({app:{getPath:()=>profile.root}}));
import {listVelocityProperties,applyVelocityPropertyEdits,getVelocityProperties,saveVelocityProperties} from "../../../main/lib/velocity-properties";
import type {ServerRecord} from "@shared/types";
const config=[
 '# Config version. Do not edit',
 'config-version = "2.9"',
 'bind = "127.0.0.1:25577"',
 'motd = "<blue>Network #1"  # visible in list',
 'show-max-players = 500',
 'online-mode = true',
 'player-info-forwarding-mode = "MODERN"',
 'forwarding-secret-file = "forwarding.secret"',
 '',
 '[ping-passthrough]',
 'version = false',
 '',
 '[servers]',
 'lobby = "127.0.0.1:25566"',
 'try = [',
 '  "lobby", # primary',
 ']',
 '[forced-hosts]',
 '"example.com" = ["lobby"]',
 '',
 '[advanced]',
 'compression-level = -1',
 'connection-timeout = 5000',
 '',
 '[query]',
 'enabled = false',
 'port = 25565',
 'map = "Velocity"',
 ''
].join("\r\n");
test("reads actual TOML groups, preserves comments and typed fields, does not expose a forwarding secret",()=>{
 const items=listVelocityProperties(config,true);
 expect(items.find(p=>p.key==="motd")).toMatchObject({value:"<blue>Network #1",kind:"string"});
 expect(items.find(p=>p.key==="advanced.compression-level")).toMatchObject({value:"-1",kind:"integer"});
 expect(items.find(p=>p.key==="query.enabled")).toMatchObject({value:"false",kind:"boolean"});
 expect(items.find(p=>p.key==="servers.try")).toMatchObject({kind:"readonly",lockedReason:"Managed in Network"});
 expect(items.find(p=>p.key==="online-mode")?.lockedReason).toBeTruthy();
 expect(items.find(p=>p.key==="forwarding-secret-file")?.lockedReason).toBeTruthy();
 const next=applyVelocityPropertyEdits(config,[{key:"motd",value:'Hello "world" # network'},{key:"show-max-players",value:"100"},{key:"query.enabled",value:"true"}],true);
 expect(next).toBe(config.replace('motd = "<blue>Network #1"','motd = "Hello \\"world\\" # network"').replace("show-max-players = 500","show-max-players = 100").replace("enabled = false","enabled = true"));
 expect(listVelocityProperties(next,true).find(p=>p.key==="motd")?.value).toBe('Hello "world" # network');
 expect(applyVelocityPropertyEdits(config,[],true)).toBe(config);
});
test("rejects injection, unknown and network-owned settings and invalid typed values",()=>{
 for(const edit of [{key:"motd",value:"a\nonline-mode=false"},{key:"online-mode",value:"false"},{key:"servers.lobby",value:"127.0.0.1:25599"},{key:"forwarding-secret-file",value:"other"},{key:"advanced.compression-level",value:"10"},{key:"show-max-players",value:"-1"},{key:"query.enabled",value:"1"},{key:"query.port",value:"65536"},{key:"unknown",value:"true"}]){
   expect(()=>applyVelocityPropertyEdits(config,[edit],true)).toThrow();
 }
 expect(()=>applyVelocityPropertyEdits(config,[{key:"motd",value:"1"},{key:"motd",value:"2"}],true)).toThrow("Duplicate");
 expect(()=>listVelocityProperties(config.replace("online-mode = true","online-mode = true\r\nonline-mode = false"),true)).toThrow("Duplicate");
});
test("persists only approved edits with a revision check and rejects occupied backend port",async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"velocity-properties-"));
 profile.root=root;
 const make=(id:string,framework:string):ServerRecord=>({id,name:id,framework,version:framework==="Velocity"?"4.3.1":"26.4",ramMB:1024,status:"Offline",players:"0/20",createdAt:"2026-01-01",serverPath:path.join(root,id)});
 const proxy=make("proxy","Velocity"),backend=make("backend","Paper");
 try{
  await fs.mkdir(proxy.serverPath);await fs.mkdir(backend.serverPath);
  const file=path.join(proxy.serverPath,"velocity.toml");
  await fs.writeFile(file,config);
  await fs.writeFile(path.join(backend.serverPath,"server.properties"),"server-port=25566\n");
  const original=await getVelocityProperties(proxy);
  expect(original.success).toBe(true);
  const conflict=await saveVelocityProperties(proxy,[proxy,backend],original.revision!,[{key:"bind",value:"127.0.0.1:25566"}]);
  expect(conflict).toMatchObject({success:false,error:expect.stringContaining("Port already assigned")});
  expect(await fs.readFile(file,"utf8")).toBe(config);
  const saved=await saveVelocityProperties(proxy,[proxy,backend],original.revision!,[{key:"motd",value:"New MOTD"}]);
  expect(saved.success,saved.error).toBe(true);
  expect(saved.revision).not.toBe(original.revision);
  expect(await fs.readFile(file,"utf8")).toContain('motd = "New MOTD"  # visible in list');
  const stale=await saveVelocityProperties(proxy,[proxy,backend],original.revision!,[{key:"motd",value:"Old draft"}]);
  expect(stale).toMatchObject({success:false,error:expect.stringContaining("Reload")});
  expect(await fs.readFile(file,"utf8")).toContain("New MOTD");
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
