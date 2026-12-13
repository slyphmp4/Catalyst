import { execFile } from "child_process";
import path from "path";

export function parseProcessMemory(value: string, unit: "bytes" | "kib"): number | null {
  const clean = value.trim();
  if (!/^\d+$/.test(clean)) return null;
  const n = Number(clean);
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  return Math.max(1, Math.round(n / (unit === "bytes" ? 1048576 : 1024)));
}

/** tasklist CSV is localized: parse the PID and numeric memory field, not the unit text. */
export function parseTasklistMemory(stdout: string, pid: number): number | null {
  for (const line of stdout.split(/\r?\n/)) {
    const row = /^"([^"]*)","(\d+)","([^"]*)","([^"]*)","([^"]*)"\s*$/.exec(line.trim());
    if (!row || Number(row[2]) !== pid) continue;
    const value = /^([0-9][0-9.,\s\u00a0\u202f]*)\s*[^\d\s.,]+$/.exec(row[5].trim());
    if (!value) return null;
    return parseProcessMemory(value[1].replace(/[.,\s\u00a0\u202f]/g, ""), "kib");
  }
  return null;
}

function run(file: string, args: string[], timeout: number): Promise<string | null> {
  return new Promise(resolve => {
    execFile(file, args, { timeout, windowsHide: true, maxBuffer: 64 * 1024 }, (err, stdout) => resolve(err ? null : stdout));
  });
}

/** Read the Java process resident memory, independently of server commands and plugins. */
export async function getProcessMemoryMB(pid: number): Promise<number | null> {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 2147483647) return null;
  if (process.platform === "win32") {
    const system = path.join(process.env.SystemRoot || "C:\\Windows", "System32");
    const output = await run(path.join(system, "WindowsPowerShell", "v1.0", "powershell.exe"), [
      "-NoProfile", "-NonInteractive", "-Command",
      "(Get-Process -Id " + pid + " -ErrorAction Stop).WorkingSet64.ToString([Globalization.CultureInfo]::InvariantCulture)"
    ], 5000);
    const memory = output === null ? null : parseProcessMemory(output, "bytes");
    if (memory !== null) return memory;
    const fallback = await run(path.join(system, "tasklist.exe"), ["/FI", "PID eq " + pid, "/FO", "CSV", "/NH"], 3000);
    return fallback === null ? null : parseTasklistMemory(fallback, pid);
  }
  const output = await run("ps", ["-o", "rss=", "-p", String(pid)], 5000);
  return output === null ? null : parseProcessMemory(output, "kib");
}
