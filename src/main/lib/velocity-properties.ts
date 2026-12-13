import fs from "fs/promises";
import crypto from "crypto";
import net from "net";
import type {ServerRecord} from "@shared/types";
import type {VelocityProperty,VelocityPropertyEdit,VelocityPropertiesResult} from "@shared/velocity-properties";
import {assertRegularServerFile,resolveSafeServerPath} from "./safety";
import {readVelocityConnection,parseVelocityConnection} from "./velocity-config";
import {assertNoPendingRestore} from "./restore-guard";
import {assertNetworkTransactionClear,isNetworkMember,reserveNetworkMutation} from "./velocity-network";

type Entry=VelocityProperty & {start:number;end:number;prefix:string;suffix:string};
const MAX=128*1024;
const hash=(text:string)=>crypto.createHash("sha256").update(text).digest("hex");
const header=/^\s*\[([A-Za-z0-9_-]+)\]\s*(?:#.*)?$/;
const assignment=/^(\s*(?:[A-Za-z0-9_-]+|"(?:[^"\\]|\\.)*"|'[^']+')\s*=\s*)(.*)$/;
const rootFields=new Set(["bind","motd","show-max-players","online-mode","force-key-authentication","prevent-client-proxy-connections","announce-forge","kick-existing-players","sample-players-in-ping","enable-player-address-logging","ping-passthrough"]);
const advancedFields=new Set(["compression-threshold","compression-level","login-ratelimit","connection-timeout","read-timeout","haproxy-protocol","tcp-fast-open","bungee-plugin-message-channel","show-ping-requests","failover-on-unexpected-server-disconnect","announce-proxy-commands","log-command-executions","log-player-connections","accepts-transfers","enable-reuse-port","command-rate-limit","forward-commands-if-rate-limited","kick-after-rate-limited-commands","tab-complete-rate-limit","kick-after-rate-limited-tab-completes"]);
const groups:Record<string,Set<string>>={"":rootFields,advanced:advancedFields,query:new Set(["enabled","port","map","show-plugins"]),"ping-passthrough":new Set(["version","players","description","favicon","modinfo"]),"packet-limiter":new Set(["interval","packets-per-second","bytes-per-second","decompressed-bytes-per-second"])};
function reason(section:string,key:string,linked:boolean):string|undefined{
  if(section==="servers"||section==="forced-hosts")return "Managed in Network";
  if(!section&&key==="config-version")return "Managed by Velocity";
  if(!section&&["player-info-forwarding-mode","forwarding-secret-file"].includes(key))return "Managed forwarding";
  if(!section&&key==="online-mode"&&linked)return "Required by linked servers";
  if(!Object.prototype.hasOwnProperty.call(groups,section)||!groups[section].has(key))return "Unsupported setting format";
  return undefined;
}
/** Scan the standard Velocity TOML shape without reserializing the file.
 * Preserve comments, order, whitespace and complex values. Refuse ambiguous
 * syntax instead of making a potentially destructive partial edit. */
function scanValue(raw:string){
  let quote="",escaped=false,depth=0,comment=-1;
  for(let i=0;i<raw.length;i++){
    const c=raw[i];
    if(quote){
      if(escaped){escaped=false;continue;}
      if(quote==='"'&&c==="\\"){escaped=true;continue;}
      if(c===quote)quote="";
    }else if(c==='"'||c==="'"){if(raw.slice(i,i+3)===c.repeat(3))throw new Error("Multiline TOML strings require the Files editor");quote=c;}
    else if(c==="#" ){comment=i;break;}
    else if(c==="["||c==="{")depth++;
    else if(c==="]"||c==="}")depth--;
    if(depth<0)throw new Error("Invalid TOML value");
  }
  if(quote||escaped)throw new Error("Unterminated TOML string");
  const part=comment<0?raw:raw.slice(0,comment);
  return {value:part.trimEnd(),suffix:part.slice(part.trimEnd().length)+(comment<0?"":raw.slice(comment)),depth};
}
function parse(text:string,linked:boolean):Entry[]{
  const lines=text.split(/\r?\n/),entries:Entry[]=[],seen=new Set<string>(),sections=new Set<string>();
  let section="";
  for(let i=0;i<lines.length;i++){
    const line=lines[i];if(!line.trim()||line.trimStart().startsWith("#"))continue;
    const h=header.exec(line);
    if(h){section=h[1];if(sections.has(section))throw new Error("Duplicate TOML section: "+section);sections.add(section);continue;}
    const m=assignment.exec(line);if(!m)throw new Error("Unsupported TOML syntax at line "+(i+1));
    const keyText=m[1].slice(0,m[1].lastIndexOf("=")).trim();
    const name=keyText.startsWith('"')?JSON.parse(keyText):keyText.startsWith("'")?keyText.slice(1,-1):keyText;
    const key=section?section+"."+name:name;
    if(seen.has(key))throw new Error("Duplicate TOML setting: "+key);seen.add(key);
    const start=i,first=scanValue(m[2]);let depth=first.depth;
    while(depth>0){if(++i>=lines.length)throw new Error("Unterminated TOML collection"); // Continuation can close brackets from previous lines.
      const current=lines[i];
      // Count balanced delimiters using a synthetic opening prefix.
      depth=scanValue("[".repeat(depth)+current).depth;
    }
    const raw=first.value.trim();
    let kind:VelocityProperty["kind"]="readonly",value=lines.slice(start,i+1).join("\n").slice(m[1].length).trim();
    if(start===i){
      if(/^(true|false)$/.test(raw)){kind="boolean";value=raw;}
      else if(/^-?\d+$/.test(raw)&&Number.isSafeInteger(Number(raw))){kind="integer";value=raw;}
      else if(raw.startsWith('"')&&raw.endsWith('"')){
        try{const parsed=JSON.parse(raw);if(typeof parsed==="string"){kind="string";value=parsed;}}catch{/* unsupported escapes remain read-only */}
      }else if(/^'[^']*'$/.test(raw)){kind="string";value=raw.slice(1,-1);}
    }
    const lockedReason=reason(section,name,linked)??(kind==="readonly"?"Complex TOML value":undefined);
    entries.push({key,section,value,kind,lockedReason,start,end:i,prefix:m[1],suffix:first.suffix});
  }
  return entries;
}
export function listVelocityProperties(text:string,linked:boolean):VelocityProperty[]{
  return parse(text,linked).map(({key,section,value,kind,lockedReason})=>({key,section,value,kind,lockedReason}));
}
function encode(entry:Entry,value:string):string{
  if(typeof value!=="string"||value.length>4096||/[\r\n\0]/.test(value))throw new Error("Invalid value for "+entry.key);
  if(entry.kind==="boolean"){if(!/^(true|false)$/.test(value))throw new Error("Expected true or false: "+entry.key);return value;}
  if(entry.kind==="integer"){
    if(!/^-?\d+$/.test(value)||!Number.isSafeInteger(Number(value)))throw new Error("Expected an integer: "+entry.key);
    const n=Number(value);
    if(entry.key==="show-max-players"&&(n<1||n>2147483647)||entry.key==="query.port"&&(n<1||n>65535)||
      entry.key==="advanced.compression-level"&&(n< -1||n>9)||entry.key==="advanced.compression-threshold"&&n< -1||
      /(?:timeout|ratelimit|rate-limit)$/.test(entry.key)&&n<0||
      entry.key==="packet-limiter.interval"&&n<1||entry.key.startsWith("packet-limiter.")&&n< -1||
      n< -2147483648||n>2147483647)throw new Error("Value out of range: "+entry.key);
    return String(n);
  }
  if(entry.kind!=="string")throw new Error("Read-only setting: "+entry.key);
  if(/[\x00-\x1f\x7f]/.test(value))throw new Error("Control characters are not supported");
  if(entry.key==="ping-passthrough"&&!["disabled","mods","description","all"].includes(value.toLowerCase()))throw new Error("Invalid ping-passthrough mode");
  return JSON.stringify(value);
}
export function applyVelocityPropertyEdits(text:string,edits:VelocityPropertyEdit[],linked:boolean):string{
  if(!Array.isArray(edits)||edits.length>256)throw new Error("Invalid property changes");
  const entries=parse(text,linked),map=new Map(entries.map(e=>[e.key,e])),seen=new Set<string>();
  const lines=text.split(/\r?\n/);
  for(const edit of edits){
    if(!edit||typeof edit.key!=="string"||seen.has(edit.key))throw new Error("Duplicate or invalid property");
    seen.add(edit.key);
    const entry=map.get(edit.key);
    if(!entry||entry.lockedReason||entry.kind==="readonly")throw new Error("Read-only or unknown setting: "+edit.key);
    if(entry.value===edit.value)continue;
    lines[entry.start]=entry.prefix+encode(entry,edit.value)+entry.suffix;
  }
  return lines.join(text.includes("\r\n")?"\r\n":"\n");
}
async function read(root:string){
  const file=resolveSafeServerPath(root,"velocity.toml"),stat=await assertRegularServerFile(file);
  if(stat.size>MAX)throw new Error("Velocity configuration is too large");
  return {file,text:await fs.readFile(file,"utf8")};
}
export async function getVelocityProperties(server:ServerRecord):Promise<VelocityPropertiesResult>{
  try{
    if(server.framework!=="Velocity")throw new Error("Not a Velocity proxy");
    const {text}=await read(server.serverPath);
    return {success:true,revision:hash(text),properties:listVelocityProperties(text,await isNetworkMember(server.id))};
  }catch(e){return {success:false,error:e instanceof Error?e.message:String(e)};}
}
export async function saveVelocityProperties(server:ServerRecord,records:ServerRecord[],revision:string,edits:VelocityPropertyEdit[]):Promise<VelocityPropertiesResult>{
  const release=reserveNetworkMutation();
  if(!release)return {success:false,error:"Another network operation is in progress"};
  try{
    if(server.framework!=="Velocity")throw new Error("Not a Velocity proxy");
    await assertNetworkTransactionClear();await assertNoPendingRestore(server.serverPath);
    const {file,text}=await read(server.serverPath);
    if(hash(text)!==revision)throw new Error("Configuration changed. Reload properties before saving.");
    const linked=await isNetworkMember(server.id),updated=applyVelocityPropertyEdits(text,edits,linked);
    if(Buffer.byteLength(updated)>MAX)throw new Error("Configuration is too large");
    const before=parseVelocityConnection(text),after=parseVelocityConnection(updated);
    if(after.host!==before.host||after.port!==before.port){
      if(after.host!=="localhost"&&!net.isIP(after.host))throw new Error("Bind must use an IP address or localhost");
      if(after.port<1024)throw new Error("Use a port between 1024 and 65535");
      for(const other of records){
        if(other.id===server.id)continue;
        if(other.framework==="Velocity"){
          if((await readVelocityConnection(other.serverPath)).port===after.port)throw new Error("Port already assigned to "+other.name);
        }else{
          if(other.proxyLink?.port===after.port)throw new Error("Port already assigned to "+other.name);
          const props=resolveSafeServerPath(other.serverPath,"server.properties");
          let port=25565;
          try{const stat=await assertRegularServerFile(props);if(stat.size>MAX)throw new Error("Backend configuration too large");port=Number(/^\s*server-port\s*=\s*(\d+)\s*$/m.exec(await fs.readFile(props,"utf8"))?.[1]??25565);}
          catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")throw e;}
          if(port===after.port)throw new Error("Port already assigned to "+other.name);
        }
      }
      await new Promise<void>((resolve,reject)=>{
        const listener=net.createServer();
        listener.once("error",()=>reject(new Error("Bind address or port is unavailable")));
        listener.listen({host:after.host,port:after.port,exclusive:true},()=>listener.close(error=>error?reject(error):resolve()));
      });
    }
    if(updated!==text){
      const temp=file+".catalyst-"+crypto.randomUUID();
      try{
        const h=await fs.open(temp,"wx",0o600);try{await h.writeFile(updated);await h.sync();}finally{await h.close();}
        if((await read(server.serverPath)).text!==text)throw new Error("Configuration changed. Reload properties before saving.");
        await fs.rename(temp,file);
      }finally{await fs.rm(temp,{force:true}).catch(()=>{});}
    }
    return {success:true,revision:hash(updated),properties:listVelocityProperties(updated,linked)};
  }catch(e){return {success:false,error:e instanceof Error?e.message:String(e)};}finally{release();}
}
