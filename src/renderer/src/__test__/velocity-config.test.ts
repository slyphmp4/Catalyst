// @vitest-environment node
import { expect,test } from "vitest";
import fs from "fs/promises";
import path from "path";
import os from "os";
import AdmZip from "adm-zip";
import { prepareVelocityConfig,parseVelocityConnection,initializeVelocityConfig } from "../../../main/lib/velocity-config";
import { assertVelocityPluginJar } from "../../../main/lib/velocity-plugin";
import { isVelocityListeningLine,isVelocityReadyLine } from "../../../main/lib/startup-policy";
import { parseVelocityPlayerCount } from "@shared/velocity-policy";
const template = [
 'config-version = "2.9"',
 'bind = "0.0.0.0:25565"',
 'online-mode = true',
 'show-max-players = 500',
 'player-info-forwarding-mode = "NONE"',
 'forwarding-secret-file = "forwarding.secret"',
 '[servers]',
 'lobby = "127.0.0.1:30066"',
 'factions = "127.0.0.1:30067"',
 '',
 'try = [',
 '    "lobby"',
 ']',
 '[forced-hosts]',
 '"lobby.example.com" = ["lobby"]',
 '[advanced]',
 'compression-threshold = 256',
].join("\n");
test("safe local proxy config removes example destinations and keeps online authentication",()=>{
 const config=prepareVelocityConfig(template,25578);
 expect(config).toContain('online-mode = true');
 expect(config).toContain('player-info-forwarding-mode = "MODERN"');
 expect(config).toContain('[servers]\ntry = []');
 expect(config).not.toContain('30066');
 expect(config).not.toContain('example.com');
 expect(config).toContain('compression-threshold = 256');
 expect(parseVelocityConnection(config)).toEqual({host:"127.0.0.1",port:25578,advertisedPlayers:500});
 expect(()=>prepareVelocityConfig("bad",25577)).toThrow();
 expect(()=>parseVelocityConnection('bind = "127.0.0.1:99999"')).toThrow();
});
test("initialization creates independent secret without overwriting existing config",async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"velocity-config-"));
 try {
   const jar=path.join(root,"velocity.jar"), zip=new AdmZip();
   zip.addFile("default-velocity.toml",Buffer.from(template));
   zip.writeZip(jar);
   await initializeVelocityConfig(root,jar,25577);
   const secret=await fs.readFile(path.join(root,"forwarding.secret"),"utf8");
   expect(secret).toMatch(/^[a-f0-9]{64}$/);
   await expect(initializeVelocityConfig(root,jar,25578)).rejects.toMatchObject({code:"EEXIST"});
   expect(await fs.readFile(path.join(root,"forwarding.secret"),"utf8")).toBe(secret);
 } finally {await fs.rm(root,{recursive:true,force:true});}
});
test("proxy plugin metadata is mandatory even when a catalog declares Velocity",async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"velocity-plugin-"));
 try {
  const valid=path.join(root,"valid.jar"),other=path.join(root,"paper.jar");
  const a=new AdmZip();a.addFile("velocity-plugin.json",Buffer.from(JSON.stringify({id:"example",main:"dev.example.Plugin"})));a.writeZip(valid);
  const b=new AdmZip();b.addFile("plugin.yml",Buffer.from("name: example"));b.writeZip(other);
  await expect(assertVelocityPluginJar(valid)).resolves.toBeUndefined();
  await expect(assertVelocityPluginJar(other)).rejects.toThrow("Velocity plugin descriptor");
 } finally {await fs.rm(root,{recursive:true,force:true});}
});
test("understands proxy readiness and global count without interpreting game-world logs",()=>{
 expect(isVelocityListeningLine("[12:00:00 INFO]: Listening on /127.0.0.1:25577")).toBe(true);
 expect(isVelocityReadyLine("[12:00:01 INFO]: Done (1.25s)!")).toBe(true);
 expect(isVelocityReadyLine('[Server thread/INFO]: Done (1.25s)! For help, type "help"')).toBe(false);
 expect(parseVelocityPlayerCount("[12:00:02 INFO]: 0 players are currently connected to the proxy.")).toBe(0);
 expect(parseVelocityPlayerCount("[12:00:02 INFO]: 1 player is currently connected to the proxy.")).toBe(1);
 expect(parseVelocityPlayerCount("[12:00:02 INFO]: 9 players are currently connected to the proxy.")).toBe(9);
 expect(parseVelocityPlayerCount("[12:00:02 WARN]: 9 players are currently connected to the proxy.")).toBeNull();
});
