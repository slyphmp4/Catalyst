import AdmZip from "adm-zip";
import { assertRegularServerFile } from "./safety";

export async function assertVelocityPluginJar(file: string): Promise<void> {
  const stat = await assertRegularServerFile(file);
  if (stat.size > 128*1024*1024) throw new Error("Velocity plugin archive too large to verify");
  const zip = new AdmZip(file);
  const entries = zip.getEntries().filter(entry=>entry.entryName==="velocity-plugin.json");
  if (entries.length !== 1 || entries[0].isDirectory || entries[0].header.size > 128*1024) throw new Error("Downloaded JAR does not contain a valid Velocity plugin descriptor");
  const descriptor = JSON.parse(entries[0].getData().toString("utf8"));
  if (!descriptor || typeof descriptor.id !== "string" || !/^[a-z][a-z0-9_-]{0,63}$/.test(descriptor.id) ||
      typeof descriptor.main !== "string" || !/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(descriptor.main)) throw new Error("Invalid velocity-plugin.json metadata");
}
