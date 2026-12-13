import { useEffect,useState } from "react"
import { FileText,Save,RefreshCw,Lock } from "lucide-react"
import { Card,CardHeader,CardTitle,CardDescription,CardContent } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { Alert,AlertDescription } from "@/components/ui/alert"
import { Spinner } from "@/components/ui/spinner"
import type {ServerRecord} from "@shared/types"
import type {VelocityProperty,VelocityPropertiesResult} from "@shared/velocity-properties"

const titles:Record<string,string>={"":"General",advanced:"Advanced",query:"Query","ping-passthrough":"Ping passthrough","packet-limiter":"Packet limiter",servers:"Servers","forced-hosts":"Forced hosts"}
export function VelocityPropertiesTab({server,onSaved}:{server:ServerRecord;onSaved:()=>void|Promise<void>}) {
  const [snapshot,setSnapshot]=useState<VelocityPropertiesResult|null>(null)
  const [draft,setDraft]=useState<Record<string,string>>({})
  const [filter,setFilter]=useState("")
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState<string|null>(null)
  const [saved,setSaved]=useState(false)
  const stopped=server.status==="Offline"||server.status==="Idle"
  const load=async()=>{
    setBusy(true);setError(null);setSaved(false)
    try{
      const result=await window.context.getVelocityProperties(server.id)
      if(!result.success){setSnapshot(null);setError(result.error??"Unable to read velocity.toml")}
      else{setSnapshot(result);setDraft({})}
    }catch(e){setError(e instanceof Error?e.message:String(e))}
    finally{setBusy(false)}
  }
  useEffect(()=>{
    let cancelled=false
    window.context.getVelocityProperties(server.id).then(result=>{
      if(cancelled)return
      if(result.success){setSnapshot(result);setDraft({})}
      else setError(result.error??"Unable to read velocity.toml")
    }).catch(e=>{if(!cancelled)setError(e instanceof Error?e.message:String(e))})
    return ()=>{cancelled=true}
  },[server.id])
  const entries=snapshot?.properties??[]
  const changes=entries.filter(p=>!p.lockedReason&&draft[p.key]!==undefined&&draft[p.key]!==p.value).map(p=>({key:p.key,value:draft[p.key]}))
  const save=async()=>{
    if(!snapshot?.revision||!stopped||!changes.length)return
    setBusy(true);setError(null);setSaved(false)
    try{
      const result=await window.context.saveVelocityProperties(server.id,snapshot.revision,changes)
      if(!result.success)setError(result.error??"Could not save velocity.toml")
      else{setSnapshot(result);setDraft({});setSaved(true);await onSaved()}
    }catch(e){setError(e instanceof Error?e.message:String(e))}
    finally{setBusy(false)}
  }
  const groups=new Map<string,VelocityProperty[]>()
  for(const p of entries){
    if(!p.key.toLowerCase().includes(filter.toLowerCase()))continue
    const list=groups.get(p.section)??[];list.push(p);groups.set(p.section,list)
  }
  return <Card>
    <CardHeader className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
      <div><CardTitle>Server Properties</CardTitle><CardDescription>Configure velocity.toml</CardDescription></div>
      <div className="flex flex-wrap items-center gap-2">
        <Input aria-label="Search properties" placeholder="Search properties" value={filter} onChange={e=>setFilter(e.target.value)} className="h-9 w-[220px]"/>
        <Button size="sm" variant="outline" aria-label="Reload properties" title="Reload properties" disabled={busy||changes.length>0} onClick={()=>void load()}><RefreshCw className="h-4 w-4"/></Button>
        {changes.length>0&&<Button size="sm" variant="ghost" disabled={busy} onClick={()=>setDraft({})}>Reset</Button>}
        <Button onClick={()=>void save()} disabled={busy||!stopped||!changes.length}>{busy?<Spinner className="mr-2"/>:<Save className="h-4 w-4 mr-1"/>}Save{changes.length>0?" ("+changes.length+")":""}</Button>
      </div>
    </CardHeader>
    <CardContent className="space-y-3">
      {error&&<Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
      {saved&&<p role="status" className="text-sm text-primary">Saved. Start Velocity to apply changes.</p>}
      {!stopped&&<p className="text-xs text-muted-foreground">Stop Velocity to edit its properties.</p>}
      {!snapshot&&!error&&<div className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner/>Loading velocity.toml…</div>}
      {snapshot&&<><div className="grid grid-cols-2 gap-3 text-xs text-muted-foreground"><span>Property</span><span>Value</span></div>
      <div className="max-h-[520px] overflow-auto flex flex-col gap-2 pr-1">
        {[...groups].map(([section,items])=><section key={section} className="rounded-2xl border border-border bg-background/35 p-3">
          <div className="mb-2.5 flex items-center justify-between"><h3 className="text-[11px] font-semibold uppercase tracking-[0.12em]">{titles[section]??section}</h3><span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">{items.length}</span></div>
          <div className="grid gap-2">{items.map(p=>{
            const value=draft[p.key]??p.value,disabled=busy||!stopped||!!p.lockedReason
            const update=(value:string)=>{setDraft(prev=>({...prev,[p.key]:value}));setSaved(false)}
            return <div key={p.key} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center gap-3 rounded-xl border border-border bg-card px-3 py-2">
              <div className="flex min-w-0 items-center gap-2">{p.lockedReason?<Lock className="h-3 w-3 shrink-0 text-muted-foreground"/>:<FileText className="h-3 w-3 shrink-0 text-primary"/>}<div className="min-w-0"><span title={p.key} className="block truncate font-mono text-xs text-muted-foreground">{section?p.key.slice(section.length+1):p.key}</span>{p.lockedReason&&<span className="text-[10px] text-muted-foreground">{p.lockedReason}</span>}</div></div>
              {p.kind==="boolean"?<div className="flex items-center gap-2"><Switch aria-label={p.key} checked={value==="true"} disabled={disabled} onCheckedChange={v=>update(String(v))}/><span className="font-mono text-xs text-muted-foreground">{value}</span></div>:p.kind==="readonly"||p.lockedReason?<span className="break-all whitespace-pre-wrap font-mono text-xs text-muted-foreground">{value}</span>:<Input aria-label={p.key} className="h-8 font-mono text-xs" value={value} disabled={disabled} inputMode={p.kind==="integer"?"numeric":undefined} onChange={e=>update(e.target.value)}/>}
            </div>
          })}</div>
        </section>)}
        {!groups.size&&<p className="text-xs text-muted-foreground">No properties match that search.</p>}
      </div></>}
      {!stopped?null:<p className="text-xs text-muted-foreground">Routing and forwarding settings are managed in Network. Changing bind can expose the proxy to other devices.</p>}
    </CardContent>
  </Card>
}
