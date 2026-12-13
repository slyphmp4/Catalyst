// @vitest-environment node
import { EventEmitter } from "events";
import { PassThrough } from "stream";
import { beforeEach, afterEach, expect, test, vi } from "vitest";
import type { BrowserWindow } from "electron";
const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  getServer: vi.fn(),
  updateStatus: vi.fn(async (_id: string, _status: string, _players?: string) => {}),
  ensureJava: vi.fn(),
  send: vi.fn(),
}));
vi.mock("child_process", () => ({ spawn: mocks.spawn }));
vi.mock("electron", () => ({}));
vi.mock("../../../main/lib/server-manager", () => ({
  getServer: mocks.getServer, getServers: async () => [],
  updateServerStatus: mocks.updateStatus, getServerProperties: async () => [],
  installCatalystPlugin: async () => true,
}));
vi.mock("../../../main/lib/java-manager", () => ({
  getRequiredJavaVersion: async () => 25, ensureJavaInstalled: mocks.ensureJava, getJavaHome: () => "/java",
}));
vi.mock("../../../main/lib/restore-guard", () => ({ assertNoPendingRestore: async () => {} }));
vi.mock("../../../main/lib/process-memory", () => ({ getProcessMemoryMB: async () => 200 }));
vi.mock("../../../main/lib/ngrok-manager", () => ({
  startNgrokTunnel: async () => ({success:false}), isNgrokEnabled: async () => false, isAuthtokenConfigured: async () => false,
}));
import { startServer,stopServer,isRunning } from "../../../main/lib/server-runner";

class FakeChild extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  pid = 1234;
  commands: string[] = [];
  kill = vi.fn((_signal: string) => true);
  constructor() {
    super();
    this.stdin.on("data", bytes => this.commands.push(String(bytes).trim()));
  }
  close(code = 0) { this.emit("close",code,null); }
}
const window = { isDestroyed: () => false, webContents: { send: mocks.send } } as unknown as BrowserWindow;
let child: FakeChild;
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  child = new FakeChild();
  mocks.spawn.mockReturnValue(child);
  mocks.getServer.mockResolvedValue({ serverPath:"/test", framework:"Fabric",version:"26.4",ramMB:2048,javaPath:"java",jarFile:"fabric.jar" });
});
afterEach(async () => {
  if (isRunning("test")) { child.close(); await vi.advanceTimersByTimeAsync(0); }
  vi.useRealTimers();
});
test("does not poll while Fabric is starting; recognizes readiness on stderr and bounds unanswered TPS probes",async()=>{
  expect(await startServer("test",window)).toEqual({success:true});
  child.stdout.write('[Server thread/INFO]: Done (1.234s) initializing a mod\n');
  await vi.advanceTimersByTimeAsync(120_000);
  expect(child.commands).toEqual([]);
  expect(mocks.send).toHaveBeenCalledWith("consoleOutput","test",expect.objectContaining({text:expect.stringContaining("Startup has not completed")}));
  child.stderr.write('[Server thread/INFO]: Done (12.345s)! For help, type "help"\n');
  await vi.advanceTimersByTimeAsync(0);
  expect(mocks.updateStatus).toHaveBeenCalledWith("test","Online","0/20");
  await vi.advanceTimersByTimeAsync(120_000);
  expect(child.commands.filter(c=>c==="tick query")).toEqual(["tick query"]);
  expect(child.commands).toContain("list");
  child.close();
  await vi.advanceTimersByTimeAsync(0);
  expect(isRunning("test")).toBe(false);
  expect(mocks.updateStatus).toHaveBeenLastCalledWith("test","Offline","0/20");
});
test("can stop hung startup, waits for close after forced termination",async()=>{
  await startServer("test",window);
  const result = stopServer("test",window);
  expect(child.commands).toEqual(["stop"]);
  child.stdout.write('[Server thread/INFO]: Done (1.234s)! For help, type "help"\n');
  await vi.advanceTimersByTimeAsync(15_000);
  expect(child.kill).toHaveBeenCalledWith("SIGKILL");
  expect(isRunning("test")).toBe(true);
  expect(mocks.updateStatus).not.toHaveBeenCalledWith("test","Online","0/20");
  child.close(1);
  await vi.advanceTimersByTimeAsync(0);
  expect(await result).toEqual({success:true});
  expect(isRunning("test")).toBe(false);
});
test("does not report successful stop or permit a second JVM when termination is unconfirmed",async()=>{
  await startServer("test",window);
  const result=stopServer("test",window);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(await result).toMatchObject({success:false,error:expect.stringContaining("1234")});
  expect(isRunning("test")).toBe(true);
  expect(await startServer("test",window)).toMatchObject({success:false});
  expect(mocks.spawn).toHaveBeenCalledOnce();
  child.close(1);
  await vi.advanceTimersByTimeAsync(0);
});
test("cancels pending Java setup without starting a JVM after cancellation",async()=>{
  mocks.getServer.mockResolvedValue({serverPath:"/test",framework:"Fabric",version:"26.4",ramMB:2048,jarFile:"fabric.jar"});
  let finish!: (value:string)=>void;
  mocks.ensureJava.mockImplementation(()=>new Promise<string>(resolve=>{finish=resolve}));
  const start = startServer("test",window);
  await vi.advanceTimersByTimeAsync(0);
  expect(mocks.ensureJava).toHaveBeenCalledOnce();
  expect(await stopServer("test",window)).toEqual({success:true});
  finish("java");
  expect(await start).toEqual({success:false,error:"Startup cancelled"});
  expect(mocks.spawn).not.toHaveBeenCalled();
  expect(isRunning("test")).toBe(false);
});
test("ignores restart-like mod output and does not automatically relaunch on exit",async()=>{
  await startServer("test",window);
  child.stdout.write('[Server thread/INFO]: [ExampleMod] Server is restarting its TPS analyzer\n');
  child.close(1);
  await vi.advanceTimersByTimeAsync(3000);
  expect(mocks.spawn).toHaveBeenCalledOnce();
  expect(isRunning("test")).toBe(false);
});

test("publishes Fabric tick feedback and continues bounded polling after valid responses",async()=>{
  await startServer("test",window);
  child.stdout.write('[Server thread/INFO] (Minecraft) Done (12.345s)! For help, type "help"\n');
  await vi.advanceTimersByTimeAsync(10_000);
  expect(child.commands.filter(c=>c==="tick query")).toEqual(["tick query"]);
  child.stdout.write("[Server thread/INFO] (Minecraft) System chat: The game is running normally\n");
  child.stdout.write("[Server thread/INFO] (Minecraft) System chat: Target tick rate: 20.0 per second.\n");
  child.stdout.write("[Server thread/INFO] (Minecraft) System chat: Average time per tick: 100.0ms (Target: 50.0ms)\n");
  expect(mocks.send).toHaveBeenCalledWith("serverStats",expect.objectContaining({serverId:"test",tps:10,tpsSource:"estimated"}));
  await vi.advanceTimersByTimeAsync(30_000);
  expect(child.commands.filter(c=>c==="tick query")).toEqual(["tick query","tick query"]);
  child.close();
  await vi.advanceTimersByTimeAsync(0);
});
