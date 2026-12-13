import fs from "fs/promises";
import crypto from "crypto";
import net from "net";
import AdmZip from "adm-zip";
import { assertRegularServerFile, resolveSafeServerPath } from "./safety";

export const DEFAULT_VELOCITY_PORT = 25577;

export function prepareVelocityConfig(template: string, port: number): string {
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid Velocity port");
  const bind = /^bind\s*=\s*"[^"\r\n]*"[^\S\r\n]*$/m;
  const forwarding = /^player-info-forwarding-mode\s*=\s*"[^"\r\n]*"[^\S\r\n]*$/m;
  if (!bind.test(template) || !forwarding.test(template) || !/^\[servers\]\s*$/m.test(template) || !/^\[forced-hosts\]\s*$/m.test(template)) throw new Error("Unexpected default Velocity configuration");
  // Never connect the example lobby/factions/minigames addresses automatically.
  return template.replace(bind, 'bind = "127.0.0.1:' + port + '"')
    .replace(forwarding, 'player-info-forwarding-mode = "MODERN"')
    .replace(/^\[servers\][^\S\r\n]*\r?\n[\s\S]*?(?=^\[|(?![\s\S]))/m, "[servers]\ntry = []\n\n")
    .replace(/^\[forced-hosts\][^\S\r\n]*\r?\n[\s\S]*?(?=^\[|(?![\s\S]))/m, "[forced-hosts]\n\n");
}

function canBind(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const listener = net.createServer();
    listener.once("error", () => resolve(false));
    listener.listen({host:"127.0.0.1",port,exclusive:true}, () => listener.close(() => resolve(true)));
  });
}
export async function selectVelocityPort(used: Set<number>): Promise<number> {
  for (let port = DEFAULT_VELOCITY_PORT; port < DEFAULT_VELOCITY_PORT + 100; port++) {
    if (!used.has(port) && await canBind(port)) return port;
  }
  throw new Error("No free local port for Velocity");
}

export async function initializeVelocityConfig(root: string, jarPath: string, port: number): Promise<void> {
  await assertRegularServerFile(jarPath);
  const zip = new AdmZip(jarPath);
  const template = zip.getEntry("default-velocity.toml");
  if (!template || template.header.size > 128 * 1024) throw new Error("Velocity JAR does not include a supported default configuration");
  const config = prepareVelocityConfig(template.getData().toString("utf8"),port);
  await fs.writeFile(resolveSafeServerPath(root,"velocity.toml"),config,{flag:"wx",mode:0o600});
  await fs.writeFile(resolveSafeServerPath(root,"forwarding.secret"),crypto.randomBytes(32).toString("hex"),{flag:"wx",mode:0o600});
}

export function parseVelocityConnection(text: string): { host:string; port:number; advertisedPlayers:number } {
  const root = text.split(/^\s*\[/m)[0];
  const bind = /^bind\s*=\s*"([^"\r\n]+)"\s*(?:#.*)?$/m.exec(root)?.[1];
  const match = bind && /^(?:\[([^\]]+)\]|([^:]+)):(\d+)$/.exec(bind);
  const port = match ? Number(match[3]) : 0;
  if (!match || !Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error("Invalid Velocity bind address");
  const capacity = Number(/^show-max-players\s*=\s*(\d+)/m.exec(root)?.[1] ?? 500);
  return {host:match[1] ?? match[2],port,advertisedPlayers:Number.isSafeInteger(capacity) && capacity > 0 ? capacity : 500};
}
export async function readVelocityConnection(root: string) {
  const file = resolveSafeServerPath(root,"velocity.toml");
  const stat = await assertRegularServerFile(file);
  if (stat.size > 128 * 1024) throw new Error("Velocity configuration is too large");
  return parseVelocityConnection(await fs.readFile(file,"utf8"));
}
