import type { ChildProcess } from "child_process";
import type { StartNgrokResult } from "@shared/types";

type StopResult = { success: boolean; error?: string };
type Tunnel = {
  port: number;
  child?: ChildProcess;
  publicUrl?: string;
  stopping?: Promise<StopResult>;
  cancelled?: boolean;
  cancelStartup?: () => void;
};

// A reservation covers setup, URL discovery and shutdown, including failed kills.
// Historical settings are never evidence that a forwarding process is running.
const tunnels = new Map<string, Tunnel>();

export const hasNgrokTunnel = (id: string) => tunnels.has(id);
export const isNgrokPortReserved = (port: number) => {
  for (const tunnel of tunnels.values()) if (tunnel.port === port) return true;
  return false;
};
export function getTunnelUrl(id: string) {
  const tunnel = tunnels.get(id);
  return tunnel?.cancelled ? undefined : tunnel?.publicUrl;
}

export async function stopNgrokTunnel(id: string): Promise<StopResult> {
  const tunnel = tunnels.get(id);
  if (!tunnel) return { success: true };
  if (tunnel.stopping) return tunnel.stopping;
  tunnel.cancelled = true;
  tunnel.cancelStartup?.();
  const child = tunnel.child;
  if (!child) {
    // The setup continuation checks identity before spawning.
    tunnels.delete(id);
    return { success: true };
  }

  const stopping = new Promise<StopResult>(resolve => {
    const finish = (result: StopResult) => {
      clearTimeout(timer);
      child.off("close", closed);
      resolve(result);
    };
    const closed = () => finish({ success: true });
    const timer = setTimeout(() => finish({
      success: false, error: "ngrok did not exit. Check the tunnel and retry."
    }), 5000);
    child.once("close", closed);
    try {
      // A sent signal does not confirm that the port is no longer public.
      if (!child.kill()) finish({ success: false, error: "Could not stop ngrok. Retry after it exits." });
    } catch {
      finish({ success: false, error: "Could not stop ngrok. Retry after it exits." });
    }
  });
  tunnel.stopping = stopping;
  try { return await stopping; }
  finally { tunnel.stopping = undefined; }
}

export async function stopAllTunnels(): Promise<void> {
  const results = await Promise.all([...tunnels.keys()].map(stopNgrokTunnel));
  const failed = results.find(result => !result.success);
  if (failed) throw new Error(failed.error);
}

export async function startTrackedTunnel(
  id: string, port: number,
  prepare: () => Promise<() => ChildProcess>,
  onClosed?: () => void
): Promise<StartNgrokResult> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { success: false, error: "Invalid port number" };
  const existing = tunnels.get(id);
  if (existing) {
    const publicUrl = getTunnelUrl(id);
    return publicUrl && existing.port === port
      ? { success: true, publicUrl }
      : { success: false, error: "An ngrok session is already starting, stopping or using another port." };
  }

  const tunnel: Tunnel = { port };
  tunnels.set(id, tunnel);
  const current = () => tunnels.get(id) === tunnel;
  try {
    const launch = await prepare();
    if (!current()) return { success: false, error: "Tunnel startup cancelled" };
    const child = launch();
    tunnel.child = child;
    child.on("error", () => tunnel.cancelStartup?.());
    child.once("close", () => {
      if (!current()) return;
      tunnels.delete(id);
      tunnel.cancelStartup?.();
      if (tunnel.publicUrl) onClosed?.();
    });
    // Listen only to our child. A shared agent API can return another server's URL.
    child.stderr?.resume();
    const address = await new Promise<string | undefined>(resolve => {
      let output = "";
      const finish = (url?: string) => {
        clearTimeout(timer);
        child.stdout?.off("data", read);
        child.stdout?.resume();
        tunnel.cancelStartup = undefined;
        resolve(url);
      };
      const read = (data: Buffer) => {
        const lines = (output + data.toString()).split(/\r?\n/);
        output = (lines.pop() ?? "").slice(-8192);
        for (const line of lines) {
          const match = /(?:\burl=|"url"\s*:\s*|Tunnel established at )"?tcp:\/\/([a-z0-9.-]+:([0-9]{1,5}))(?=["\s]|$)/i.exec(line);
          if (match && Number(match[2]) > 0 && Number(match[2]) <= 65535) return finish(match[1]);
        }
      };
      const timer = setTimeout(() => finish(), 10000);
      tunnel.cancelStartup = () => finish();
      child.stdout?.on("data", read);
    });
    if (!current() || tunnel.cancelled) return { success: false, error: "ngrok stopped during startup." };
    if (!address) {
      const stopped = await stopNgrokTunnel(id);
      return { success: false, error: stopped.error ?? "ngrok did not report a TCP address. Check authentication and retry." };
    }
    tunnel.publicUrl = address;
    return { success: true, publicUrl: address };
  } catch (error) {
    if (current()) await stopNgrokTunnel(id);
    return { success: false, error: error instanceof Error ? error.message : "Could not start ngrok" };
  }
}
