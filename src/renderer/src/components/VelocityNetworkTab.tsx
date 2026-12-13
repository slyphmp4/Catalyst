import { memo, useState } from "react"
import { Spinner } from "@/components/ui/spinner"
import { useNavigate } from "react-router-dom"
import { Link2, Unlink, Plus, Star, Server, ArrowDown, MoreHorizontal } from "lucide-react"
import { useServerStore } from "@/stores/serverStore"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { DropdownMenu,DropdownMenuTrigger,DropdownMenuContent,DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { canAutoLinkBackend, type NetworkAction } from "@shared/velocity-network"
import type { ServerRecord } from "@shared/types"

const stopped=(server:ServerRecord)=>server.status==="Offline"||server.status==="Idle"
function Status({server}:{server:ServerRecord}){
  return <span className="inline-flex shrink-0 items-center gap-1.5 text-xs leading-5 text-muted-foreground"><span className={"h-1.5 w-1.5 rounded-full "+(server.status==="Online"?"bg-emerald-500":stopped(server)?"bg-muted-foreground/50":"bg-amber-400")}/>{server.status==="Idle"?"Offline":server.status}</span>
}
export const VelocityNetworkTab = memo(function VelocityNetworkTab({proxyId}:{proxyId:string}) {
  const navigate=useNavigate()
  const servers=useServerStore(s=>s.servers)
  const refresh=useServerStore(s=>s.refresh)
  const proxy=servers.find(s=>s.id===proxyId)
  const games=servers.filter(s=>s.framework!=="Velocity")
  const linked=games.filter(s=>s.proxyLink?.proxyId===proxyId).sort((a,b)=>Number(b.proxyLink?.primary)-Number(a.proxyLink?.primary))
  const available=games.filter(s=>!s.proxyLink)
  const [pending, setPending] = useState<NetworkAction | null>(null)
  const [tunnel, setTunnel] = useState<{ id: string; message: string } | null>(null)
  const busy = pending !== null
  const [error,setError]=useState<string|null>(null)
  const [notice,setNotice]=useState<string|null>(null)
  const run = async (action: NetworkAction) => {
    if (busy) return
    setPending(action)
    setError(null)
    setNotice(null)
    if (!action.stopTunnel) setTunnel(null)
    try {
      const result = await window.context.changeVelocityNetwork(proxyId, action)
      if (result.code === "BACKEND_TUNNEL_ACTIVE") {
        setTunnel({ id: action.backendId, message: result.error ?? "Stop this server’s ngrok tunnel to connect." })
      } else {
        setTunnel(null)
        if (!result.success) setError(result.error ?? "Network operation failed")
        else setNotice(action.type === "attach" ? "Server linked." :
          action.type === "detach" ? "Server disconnected." : "Default server updated.")
      }
      await refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setPending(null)
    }
  }
  const create=()=>navigate("/servers?create=true&proxy="+encodeURIComponent(proxyId))
  return <section className="space-y-5 pb-10">
    <div className="flex items-center justify-between gap-4"><div><h2 className="text-lg font-semibold">Network</h2><p className="text-xs text-muted-foreground mt-1">Manage servers behind this proxy.</p></div><Button size="sm" variant="outline" disabled={busy} onClick={create}><Plus className="h-4 w-4 mr-1"/>Create server</Button></div>
    {error&&<Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
    {notice&&<p role="status" className="text-[13px] leading-5 text-foreground [overflow-wrap:anywhere]">{notice}</p>}
    <div className="rounded-xl border border-border bg-card/40 overflow-hidden">
      {proxy&&<div className="flex items-center justify-between gap-3 px-4 py-3 bg-muted/25"><div className="flex min-w-0 items-center gap-2"><Link2 className="h-4 w-4 shrink-0 text-primary"/><span className="truncate text-sm font-medium" title={proxy.name}>{proxy.name}</span><span className="text-xs text-muted-foreground">Velocity</span></div><Status server={proxy}/></div>}
      {linked.length>0?<><div className="flex items-center gap-2 px-4 pt-3 pb-2 text-xs text-muted-foreground"><ArrowDown className="h-3.5 w-3.5"/>{linked.length} linked · {linked.filter(s=>s.status==="Online"&&proxy?.status==="Online").length} both online</div>{linked.map(s=>{
        const canChange=!busy&&!!proxy&&stopped(proxy)&&stopped(s)
        return <div key={s.id} className="flex items-center gap-3 border-t border-border px-4 py-3">
          <Server className="h-4 w-4 shrink-0 text-muted-foreground"/>
          <div className="min-w-0 flex-1"><button className="flex max-w-full items-center gap-2 text-sm font-medium hover:underline" onClick={()=>navigate("/servers/"+s.id)}><span className="truncate" title={s.name}>{s.name}</span>{s.proxyLink?.primary&&<Badge variant="secondary" className="shrink-0 font-normal">Default</Badge>}</button><p className="mt-1 break-words text-xs leading-[18px] text-muted-foreground">{s.framework} · {s.proxyLink?.alias} · :{s.proxyLink?.port}</p></div>
          <div className="flex shrink-0 items-center"><Status server={s}/></div>
          <DropdownMenu><DropdownMenuTrigger asChild><Button size="icon" variant="ghost" disabled={!canChange} aria-label={"Manage "+s.name} title={!canChange?"Stop both servers to change the link":"Manage connection"}><MoreHorizontal className="h-4 w-4"/></Button></DropdownMenuTrigger><DropdownMenuContent align="end">{!s.proxyLink?.primary&&<DropdownMenuItem onClick={()=>void run({type:"primary",backendId:s.id})}><Star className="h-4 w-4 mr-2"/>Make default</DropdownMenuItem>}<DropdownMenuItem onClick={()=>void run({type:"detach",backendId:s.id})}><Unlink className="h-4 w-4 mr-2"/>Disconnect</DropdownMenuItem></DropdownMenuContent></DropdownMenu>
        </div>
      })}</>:<div className="border-t border-border py-9 px-4 text-center text-sm text-muted-foreground">{games.length?"No servers linked yet.":"No game servers yet. Create one to connect it."}</div>}
    </div>
    {available.length > 0 && (
      <div className="rounded-xl border border-border bg-card/40 overflow-hidden">
        <h3 className="px-4 py-3 text-sm font-medium">Available servers</h3>
        {available.map(server => {
          const compatible = canAutoLinkBackend(server.framework, server.version)
          const canConnect = compatible && proxy && stopped(proxy) && stopped(server)
          const prompt = tunnel?.id === server.id ? tunnel : null
          const connecting = pending?.backendId === server.id && pending.type === "attach"
          const hint = !compatible ? "Automatic linking supports Paper and Purpur 1.19 or newer."
            : !proxy ? "Proxy unavailable."
            : !stopped(proxy) ? "Stop the proxy to connect."
            : !stopped(server) ? "Stop this server to connect." : null
          return (
            <div key={server.id} className="border-t border-border px-4 py-3">
              <div className="flex items-center gap-3">
                <Server className="h-4 w-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{server.name}</p>
                  <p className="text-xs text-muted-foreground">{server.framework} {server.version}</p>
                  {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
                </div>
                <Status server={server} />
                <Button size="sm" variant="outline" disabled={busy || !canConnect}
                  onClick={() => void run({ type: "attach", backendId: server.id })}>
                  {connecting ? <><Spinner />Connecting…</> : prompt ? "Retry" : "Connect"}
                </Button>
              </div>
              {prompt && (
                <div role="alert" className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-border bg-muted/50 px-4 py-3.5">
                  <p className="min-w-[min(100%,14rem)] flex-1 text-pretty text-[13px] leading-5 text-foreground [overflow-wrap:anywhere]">
                    {prompt.message} The current public address will stop working.
                  </p>
                  <Button size="sm" disabled={busy || !canConnect}
                    onClick={() => void run({ type: "attach", backendId: server.id, stopTunnel: true })}>
                    Stop tunnel &amp; connect
                  </Button>
                </div>
              )}
            </div>
          )
        })}
      </div>
    )}
    {games.length > 0 && <p className="text-xs text-muted-foreground">Players join the default server through the proxy.</p>}
  </section>
})
