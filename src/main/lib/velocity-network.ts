import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import net from "net";
import { app } from "electron";
import type { ServerRecord } from "@shared/types";
import { canAutoLinkBackend, type NetworkAction, type NetworkResult, type ProxyLink } from "@shared/velocity-network";
import { acquireServerLifecycleLock } from "./server-lifecycle-lock";
import { assertNoPendingRestore } from "./restore-guard";
import { assertRegularServerFile,resolveSafeServerPath } from "./safety";
import { readVelocityConnection } from "./velocity-config";
import { hasNgrokTunnel, isNgrokPortReserved, stopNgrokTunnel } from "./ngrok-tunnels";

type Original = { ip:string|null; port:string|null; online:string|null; enabled:string|null; secret:string|null; velocityOnline:string|null };
type Backend = {id:string;alias:string;port:number;original:Original};
type Network = {proxyId:string;backends:Backend[]};
type State = {version:1;networks:Network[]};
type Change = {file:string;before:string|null;after:string|null};
const registry=()=>path.join(app.getPath("userData"),"velocity-networks.json");
const journal=(file:string)=>file+".pending";
const MAX=2*1024*1024;
const absent=(e:unknown)=>(e as NodeJS.ErrnoException).code==="ENOENT";
const validId=(x:unknown):x is string=>typeof x==="string" && /^[A-Za-z0-9_-]{1,128}$/.test(x);
const validPort=(x:unknown):x is number=>typeof x==="number"&&Number.isSafeInteger(x)&&x>=1024&&x<=65535;
const idle=(s:ServerRecord)=>s.status==="Offline"||s.status==="Idle";

async function readOptional(file:string):Promise<string|null>{
  try {const stat=await assertRegularServerFile(file);if(stat.size>MAX)throw new Error("Network configuration too large");return await fs.readFile(file,"utf8");}
  catch(e){if(absent(e))return null;throw e;}
}
function safeScalar(x:unknown):x is string|null {return x===null||typeof x==="string"&&x.length<=512&&!/[\r\n\0]/.test(x);}
export function parseNetworkState(text:string|null):State{
  if(text===null)return {version:1,networks:[]};
  const v=JSON.parse(text) as State;
  if(v?.version!==1||!Array.isArray(v.networks)||v.networks.length>1000)throw new Error("Invalid network registry");
  const proxies=new Set<string>(),backends=new Set<string>(),ports=new Set<number>();
  for(const n of v.networks){
    if(!validId(n?.proxyId)||proxies.has(n.proxyId)||!Array.isArray(n.backends)||n.backends.length>1000)throw new Error("Invalid proxy network");
    proxies.add(n.proxyId);
    const aliases=new Set<string>();
    for(const b of n.backends){
      if(!validId(b?.id)||b.id===n.proxyId||backends.has(b.id)||!validPort(b.port)||ports.has(b.port)||typeof b.alias!=="string"||!/^[-a-z0-9_]{1,48}$/.test(b.alias)||aliases.has(b.alias)||!b.original||
        !["ip","port","online","enabled","secret","velocityOnline"].every(k=>safeScalar(b.original[k as keyof Original])))throw new Error("Invalid linked backend");
      backends.add(b.id);ports.add(b.port);aliases.add(b.alias);
    }
  }
  if([...proxies].some(id=>backends.has(id)))throw new Error("A proxy cannot be a backend");
  return v;
}
async function load(file=registry()){return parseNetworkState(await readOptional(file));}
async function assertNoJournal(file:string){
  if(await readOptional(journal(file))!==null)throw new Error("Unfinished proxy network transaction. Keep the recovery file: "+journal(file));
}
export async function assertNetworkTransactionClear(){await assertNoJournal(registry());}
export async function decorateNetworkRecords(records:ServerRecord[],file=registry()):Promise<ServerRecord[]>{
  const state=await load(file);
  const links=new Map<string,ProxyLink>();
  for(const n of state.networks)for(const [i,b] of n.backends.entries())links.set(b.id,{proxyId:n.proxyId,alias:b.alias,port:b.port,primary:i===0});
  return records.map(s=>({...s,proxyLink:links.get(s.id)}));
}
export async function isNetworkMember(id:string):Promise<boolean>{
  const state=await load();
  return state.networks.some(n=>n.backends.length>0&&(n.proxyId===id||n.backends.some(b=>b.id===id)));
}

function property(text:string,key:string):string|null{
  const all=text.split(/\r?\n/);
  const pattern=new RegExp("^\\s*"+key+"(?:\\s*[=:]|\\s+|$)");
  for(const line of all){
    if(!line.trim()||/^\s*[#!]/.test(line))continue;
    const rawKey=line.trimStart().split(/(?<!\\)[\s=:]/)[0];
    if(rawKey.includes("\\")||/\\$/.test(line))throw new Error("Unsupported escaped/continued Java properties; normalize before linking");
    if(pattern.test(line)&&!new RegExp("^\\s*"+key+"\\s*[=:]").test(line))throw new Error("Unsupported property syntax: "+key);
  }
  const lines=all.filter(l=>new RegExp("^\\s*"+key+"\\s*[=:]").test(l));
  if(lines.length>1)throw new Error("Duplicate property: "+key);
  return lines[0]?.replace(/^[^=:]+[=:]\s*/,"").trim()??null;
}
function setProperty(text:string,key:string,value:string|null):string{
  property(text,key);
  const lines=text.split(/\r?\n/).filter(l=>!new RegExp("^\\s*"+key+"\\s*[=:]").test(l));
  if(value!==null)lines.push(key+"="+value);
  return lines.join("\n").replace(/\n+$/,"")+"\n";
}

/** Edit only the scalar fields owned by the forwarding adapter. Reject exotic
 * YAML rather than rewriting the user's whole Paper configuration. */
function yamlField(text:string,keys:string[],value?:string|null):{text:string;value:string|null}{
  const lines=text.split(/\r?\n/);
  let start=0,end=lines.length,indent=0;
  for(let i=0;i<keys.length;i++){
    const name=keys[i];
    const re=new RegExp("^"+" ".repeat(indent)+name+":(?:\\s*(.*))?$");
    const hits:number[]=[];
    for(let j=start;j<end;j++){
      if(re.test(lines[j]))hits.push(j);
      if(new RegExp("^"+" ".repeat(indent)+"(?:[\"\']"+name+"[\"\']|<<)\\s*:").test(lines[j]))throw new Error("Unsupported quoted/merged YAML key: "+name);
    }
    if(hits.length>1)throw new Error("Duplicate YAML key: "+keys.join("."));
    const at=hits[0];
    const leaf=i===keys.length-1;
    if(at===undefined){
      if(value===undefined||value===null)return {text,value:null};
      // Append absent nodes at the end of their parent block.
      const addition=keys.slice(i).map((k,j)=>" ".repeat(indent+j*2)+k+":"+(i+j===keys.length-1?" "+value:""));
      lines.splice(end,0,...addition);
      return {text:lines.join("\n").replace(/\n+$/,"")+"\n",value:null};
    }
    const raw=(re.exec(lines[at])?.[1]??"").trim();
    if(leaf){
      if(!raw||/^[{\[&*!>|]/.test(raw)||raw.includes("#"))throw new Error("Unsupported YAML scalar: "+keys.join("."));
      if(value===undefined)return {text,value:raw};
      if(value===null)lines.splice(at,1);
      else lines[at]=" ".repeat(indent)+name+": "+value;
      return {text:lines.join("\n").replace(/\n+$/,"")+"\n",value:raw};
    }
    if(raw&&!raw.startsWith("#"))throw new Error("Unsupported YAML mapping: "+name);
    start=at+1;
    let next=end;
    for(let j=start;j<end;j++){
      const l=lines[j];
      if(l.trim()&&!l.trimStart().startsWith("#")&&l.search(/\S/)<=indent){next=j;break;}
    }
    end=next;
    // Paper emits 2-space indentation; accept only this known structure.
    const child=lines.slice(start,end).find(l=>l.trim()&&!l.trimStart().startsWith("#"));
    if(child&&child.search(/\S/)!==indent+2)throw new Error("Unsupported YAML indentation: "+name);
    indent+=2;
  }
  throw new Error("Invalid YAML path");
}
const velocityPath=(key:string)=>["proxies","velocity",key];
export function buildPaperForwarding(properties:string,paper:string,port:number,secret:string,online:boolean){
  if(!validPort(port)||!/^[a-f0-9]{64}$/.test(secret))throw new Error("Invalid forwarding parameters");
  const original:Original={ip:property(properties,"server-ip"),port:property(properties,"server-port"),online:property(properties,"online-mode"),
    enabled:yamlField(paper,velocityPath("enabled")).value,secret:yamlField(paper,velocityPath("secret")).value,
    velocityOnline:yamlField(paper,velocityPath("online-mode")).value};
  if(original.online!==null&&original.online!=="true")throw new Error("Backend is already in offline mode; automatic linking would overwrite an existing authentication setup");
  if(original.enabled!==null&&original.enabled!=="false")throw new Error("Backend already has Velocity forwarding configured");
  let props=setProperty(properties,"server-ip","127.0.0.1");
  props=setProperty(props,"server-port",String(port));props=setProperty(props,"online-mode","false");
  let yaml=yamlField(paper,velocityPath("enabled"),"true").text;
  yaml=yamlField(yaml,velocityPath("secret"),JSON.stringify(secret)).text;
  yaml=yamlField(yaml,velocityPath("online-mode"),String(online)).text;
  return {properties:props,paper:yaml,original};
}
export function unlinkPaperForwarding(properties:string,paper:string,original:Original){
  let props=setProperty(properties,"online-mode",original.online??"true");
  props=setProperty(props,"server-ip",original.ip);props=setProperty(props,"server-port",original.port);
  let yaml=yamlField(paper,velocityPath("enabled"),original.enabled??"false").text;
  yaml=yamlField(yaml,velocityPath("secret"),original.secret??"''").text;
  yaml=yamlField(yaml,velocityPath("online-mode"),original.velocityOnline??"true").text;
  return {properties:props,paper:yaml};
}
function section(text:string,name:string){
  const lines=text.split(/\r?\n/);
  const start=lines.findIndex(l=>l.trim()==="["+name+"]");
  if(start<0||lines.filter(l=>l.trim()==="["+name+"]").length!==1)throw new Error("Missing or duplicate Velocity section "+name);
  let end=lines.findIndex((l,i)=>i>start&&/^\s*\[/.test(l));if(end<0)end=lines.length;
  return {lines,start,end,body:lines.slice(start+1,end).map(l=>l.trim()).filter(l=>l&&!l.startsWith("#"))};
}
function routeLines(backends:Backend[]){
  return [...backends.map(b=>b.alias+' = "127.0.0.1:'+b.port+'"'),"try = ["+backends.map(b=>JSON.stringify(b.alias)).join(", ")+"]"];
}
export function rewriteVelocityRoutes(text:string,previous:Backend[],next:Backend[]):string{
  const current=section(text,"servers"),expected=routeLines(previous);
  // Only modify an empty/generated managed section. Never discard a manual route.
  if(current.body.join("\n")!==expected.join("\n"))throw new Error("Velocity routes were changed outside Catalyst; restore the managed [servers] section before editing the network");
  if(section(text,"forced-hosts").body.length)throw new Error("Manual forced-hosts are configured; automatic network editing is disabled");
  current.lines.splice(current.start+1,current.end-current.start-1,...routeLines(next),"");
  return current.lines.join("\n").replace(/\n+$/,"")+"\n";
}
function proxySettings(config:string){
  const root=config.split(/^\s*\[/m)[0];
  const exact=(key:string)=>{const matches=root.match(new RegExp("^"+key+"\\s*=.*$","gm"));if(matches?.length!==1)throw new Error("Unexpected Velocity setting "+key);return matches[0].split("=").slice(1).join("=").trim();};
  if(!/^"modern"$/i.test(exact("player-info-forwarding-mode"))||exact("forwarding-secret-file")!=='"forwarding.secret"')throw new Error("Proxy must use managed modern forwarding and forwarding.secret");
  const online=exact("online-mode");if(online!=="true"&&online!=="false")throw new Error("Invalid proxy authentication setting");
  return online==="true";
}
function free(port:number):Promise<boolean>{
  return new Promise(resolve=>{const s=net.createServer();s.once("error",()=>resolve(false));s.listen({host:"127.0.0.1",port,exclusive:true},()=>s.close(()=>resolve(true)));});
}
async function choosePort(servers:ServerRecord[],state:State):Promise<number>{
  const used=new Set(state.networks.flatMap(n=>n.backends.map(b=>b.port)));
  for(const s of servers){
    if(s.framework==="Velocity")used.add((await readVelocityConnection(s.serverPath)).port);
    else {const text=await readOptional(resolveSafeServerPath(s.serverPath,"server.properties"))??"";const p=Number(property(text,"server-port")??25565);if(validPort(p))used.add(p);}
  }
  for(let p=25566;p<=25665;p++)if(!used.has(p)&&!isNgrokPortReserved(p)&&await free(p))return p;
  throw new Error("No free local backend port");
}
function aliasFor(server:ServerRecord,existing:Backend[]){
  const base=server.name.toLowerCase().replace(/[^a-z0-9_-]+/g,"-").replace(/^-+|-+$/g,"").slice(0,32)||"server";
  let alias=base;let suffix=2;
  while(alias==="try"||alias==="all"||existing.some(b=>b.alias===alias))alias=base+"-"+suffix++;
  return alias;
}
async function writeAtomic(file:string,text:string|null){
  await readOptional(file);
  if(text===null){await fs.unlink(file).catch(e=>{if(!absent(e))throw e;});return;}
  await fs.mkdir(path.dirname(file),{recursive:true});
  const tmp=file+".catalyst-"+crypto.randomUUID();
  try{
    const h=await fs.open(tmp,"wx",0o600);try{await h.writeFile(text);await h.sync();}finally{await h.close();}
    await fs.rename(tmp,file);
  }finally{await fs.rm(tmp,{force:true}).catch(()=>{});}
}
async function commit(file:string,changes:Change[]){
  for(const c of changes)if(await readOptional(c.file)!==c.before)throw new Error("Network configuration changed during preparation");
  const record=JSON.stringify({version:1,changes},null,2);
  if(Buffer.byteLength(record)>MAX)throw new Error("Network transaction too large");
  const marker=await fs.open(journal(file),"wx",0o600);
  try{await marker.writeFile(record);await marker.sync();}finally{await marker.close();}
  const applied:Change[]=[];
  try{
    for(const c of changes){await writeAtomic(c.file,c.after);applied.push(c);}
    await fs.unlink(journal(file));
  }catch(e){
    let failed=false;
    for(const c of applied.reverse())try{await writeAtomic(c.file,c.before);}catch{failed=true;}
    if(!failed)await fs.unlink(journal(file)).catch(()=>{});
    if(failed)throw new Error("Network rollback incomplete. Keep recovery file "+journal(file));
    throw e;
  }
}

let mutating=false;
export function reserveNetworkMutation(): (()=>void)|null {
  if(mutating)return null;
  mutating=true;
  return ()=>{mutating=false;};
}
export async function changeVelocityNetwork(records:ServerRecord[],proxyId:string,action:NetworkAction,busy:(id:string)=>boolean,file=registry()):Promise<NetworkResult>{
  const releaseMutation=reserveNetworkMutation();
  if(!releaseMutation)return {success:false,error:"Another network operation is in progress"};
  const releases:(()=>void)[]=[];
  try{
    if(!validId(proxyId)||!validId(action?.backendId)||!["attach","detach","primary"].includes(action?.type))throw new Error("Invalid network request");
    await assertNoJournal(file);
    const proxy=records.find(s=>s.id===proxyId&&s.framework==="Velocity");
    const backend=records.find(s=>s.id===action.backendId&&s.framework!=="Velocity");
    if(!proxy||!backend)throw new Error("Proxy or backend not found");
    for(const s of [proxy,backend]){
      const release=acquireServerLifecycleLock(s.id);if(!release)throw new Error("Another server operation is in progress");
      releases.push(release);
      if(!idle(s)||busy(s.id))throw new Error("Stop the proxy and selected server before changing the network");
      await assertNoPendingRestore(s.serverPath);
    }
    const before=await readOptional(file),state=parseNetworkState(before);
    const network=state.networks.find(n=>n.proxyId===proxyId)??{proxyId,backends:[]};
    const previous=[...network.backends];
    const existing=network.backends.find(b=>b.id===backend.id);
    const configFile=resolveSafeServerPath(proxy.serverPath,"velocity.toml"),config=await readOptional(configFile);
    if(config===null)throw new Error("Velocity configuration is missing");
    const online=proxySettings(config);
    const secret=(await readOptional(resolveSafeServerPath(proxy.serverPath,"forwarding.secret")))?.trim();
    if(!secret||!/^[a-f0-9]{64}$/.test(secret))throw new Error("Expected Catalyst-generated forwarding secret");
    const changes:Change[]=[];
    if(action.type==="primary"){
      if(!existing)throw new Error("Server is not linked to this proxy");
      network.backends=[existing,...previous.filter(b=>b.id!==backend.id)];
    }else{
      if(!canAutoLinkBackend(backend.framework,backend.version))throw new Error("This backend needs a dedicated forwarding adapter; automatic linking is not supported yet");
      const propFile=resolveSafeServerPath(backend.serverPath,"server.properties"),paperFile=resolveSafeServerPath(backend.serverPath,"config/paper-global.yml");
      const props=await readOptional(propFile),paper=await readOptional(paperFile);
      if(action.type==="attach"){
        if(existing||state.networks.some(n=>n.backends.some(b=>b.id===backend.id)))throw new Error("Backend is already connected to a proxy");
        if(!online)throw new Error("Automatic linking requires proxy online-mode = true");
        // useNgrok is a preference and ngrokUrl can be from a previous session.
        // The live reservation also covers startup before the public URL arrives.
        if (hasNgrokTunnel(backend.id) && action.stopTunnel !== true) {
          return { success: false, code: "BACKEND_TUNNEL_ACTIVE",
            error: "This server still has an ngrok tunnel. Stop it to route players through Velocity." };
        }
        const spigot=await readOptional(resolveSafeServerPath(backend.serverPath,"spigot.yml"));
        if(spigot&&yamlField(spigot,["settings","bungeecord"]).value==="true")throw new Error("Disable existing BungeeCord forwarding first");
        const port=await choosePort(records,state);
        const updated=buildPaperForwarding(props??"",paper??"",port,secret,online);
        network.backends.push({id:backend.id,alias:aliasFor(backend,previous),port,original:updated.original});
        changes.push({file:paperFile,before:paper,after:updated.paper},{file:propFile,before:props,after:updated.properties});
      }else{
        if(!existing)throw new Error("Server is not linked to this proxy");
        if(props===null||paper===null)throw new Error("Managed backend config missing; restore it before detaching");
        if(property(props,"server-ip")!=="127.0.0.1"||property(props,"server-port")!==String(existing.port)||property(props,"online-mode")!=="false"||yamlField(paper,velocityPath("enabled")).value!=="true")throw new Error("Managed backend settings changed; restore them before detaching");
        const updated=unlinkPaperForwarding(props,paper,existing.original);
        network.backends=previous.filter(b=>b.id!==backend.id);
        changes.push({file:propFile,before:props,after:updated.properties},{file:paperFile,before:paper,after:updated.paper});
      }
    }
    const afterConfig=rewriteVelocityRoutes(config,previous,network.backends);
    state.networks=state.networks.filter(n=>n.proxyId!==proxyId);
    if(network.backends.length)state.networks.push(network);
    // When detaching remove the route before making the backend standalone.
    const route={file:configFile,before:config,after:afterConfig};
    if(action.type==="detach")changes.unshift(route);else changes.push(route);
    changes.push({file,before,after:JSON.stringify(state,null,2)});
    // Only the explicit retry may stop this backend's tunnel. Both lifecycle
    // locks and the network reservation stay held through confirmation and commit.
    if (action.type === "attach" && action.stopTunnel === true && hasNgrokTunnel(backend.id)) {
      const result = await stopNgrokTunnel(backend.id);
      if (!result.success || hasNgrokTunnel(backend.id)) {
        return { success: false, code: "BACKEND_TUNNEL_ACTIVE",
          error: result.error ?? "The ngrok tunnel is still running. No link was saved." };
      }
    }
    await commit(file,changes);
    return {success:true};
  }catch(e){return {success:false,error:e instanceof Error?e.message:String(e)};}
  finally{for(const r of releases.reverse())r();releaseMutation();}
}

/** Fail closed if a backup, manual edit or missing proxy invalidates forwarding.
 * Check actual on-disk values every time a linked server starts. */
export async function validateNetworkStart(server:ServerRecord,records:ServerRecord[],file=registry()){
  await assertNoJournal(file);
  const state=await load(file);
  const network=state.networks.find(n=>n.proxyId===server.id||n.backends.some(b=>b.id===server.id));
  if(!network)return;
  const recordsById = new Map(records.map(record => [record.id, record]));
  const proxy = recordsById.get(network.proxyId);
  if (proxy?.framework !== "Velocity") throw new Error("Linked Velocity proxy is missing");
  const config=await readOptional(resolveSafeServerPath(proxy.serverPath,"velocity.toml"));
  const secret=(await readOptional(resolveSafeServerPath(proxy.serverPath,"forwarding.secret")))?.trim();
  if(!config||!secret||!(/^[a-f0-9]{64}$/.test(secret))||!proxySettings(config))throw new Error("Managed proxy configuration or authentication is invalid");
  rewriteVelocityRoutes(config,network.backends,network.backends);
  for(const link of network.backends){
    const backend = recordsById.get(link.id);
    if(!backend)throw new Error("Linked backend is missing");
    if (hasNgrokTunnel(link.id) || isNgrokPortReserved(link.port)) {
      throw new Error("An ngrok tunnel targets " + backend.name + ". Stop it before starting the network.");
    }
    const props=await readOptional(resolveSafeServerPath(backend.serverPath,"server.properties"));
    const paper=await readOptional(resolveSafeServerPath(backend.serverPath,"config/paper-global.yml"));
    if(!props||!paper||property(props,"server-ip")!=="127.0.0.1"||property(props,"server-port")!==String(link.port)||property(props,"online-mode")!=="false"||
      yamlField(paper,velocityPath("enabled")).value!=="true"||yamlField(paper,velocityPath("online-mode")).value!=="true"||
      ![secret,JSON.stringify(secret),"'"+secret+"'"].includes(yamlField(paper,velocityPath("secret")).value??""))throw new Error("Managed forwarding configuration changed for "+backend.name+". Repair or detach the network before starting.");
  }
}

export async function assertNetworkFileEditable(id:string,relativePath:string){
  await assertNetworkTransactionClear();
  if(!await isNetworkMember(id))return;
  const normalized=relativePath.replace(/\\/g,"/").split("/").filter(p=>p&&p!==".").join("/").toLowerCase();
  const owned=["velocity.toml","forwarding.secret","server.properties","config/paper-global.yml","spigot.yml"];
  if(!normalized||owned.some(p=>p===normalized||p.startsWith(normalized+"/")))throw new Error("This file is managed by the Velocity network. Detach first.");
}
