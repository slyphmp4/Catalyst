export type ProxyLink = { proxyId:string; alias:string; port:number; primary:boolean };
export type NetworkAction = {type:"attach"|"detach"|"primary"; backendId:string; stopTunnel?:boolean};
export type NetworkResult = {success:boolean;error?:string;code?:"BACKEND_TUNNEL_ACTIVE"};

/** Modern Paper/Purpur use config/paper-global.yml. Legacy configurations
 * and other loaders need separate forwarding adapters, never an insecure fallback. */
export function canAutoLinkBackend(framework:string, version:string):boolean {
  if (framework!=="Paper" && framework!=="Purpur") return false;
  const [major,minor]=version.split(".").map(Number);
  return major>=26 || major===1 && minor>=19;
}
