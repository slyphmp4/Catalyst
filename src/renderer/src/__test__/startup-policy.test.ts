import { expect,test } from "vitest";
import { isMinecraftReadyLine,createTickProbe } from "../../../main/lib/startup-policy";
import { buildGracefulStopCommands } from "../../../main/lib/shutdown-policy";
test("recognizes Minecraft startup on Fabric and Paper but not mod/profiler completion",()=>{
  expect(isMinecraftReadyLine('[Server thread/INFO]: Done (14.195s)! For help, type "help"')).toBe(true);
  expect(isMinecraftReadyLine('[06:47:03 INFO]: Done (1s)! For help, type "help"')).toBe(true);
  expect(isMinecraftReadyLine('[main/INFO]: Done (1.123s) loading mods')).toBe(false);
  expect(isMinecraftReadyLine('[Server thread/INFO]: [spark] Done (1.123s)!')).toBe(false);
  expect(isMinecraftReadyLine('[Server thread/WARN]: Done (1.123s)! For help, type "help"')).toBe(false);
});
test("does not flood the server with unanswered tick queries",()=>{
  const probe=createTickProbe(30,15);
  expect(probe.shouldSend(0)).toBe(true);
  expect(probe.shouldSend(10)).toBe(false);
  expect(probe.shouldSend(15)).toBe(false);
  expect(probe.isDisabled()).toBe(true);
  expect(probe.shouldSend(100)).toBe(false);
  const responding=createTickProbe(30,15);
  expect(responding.shouldSend(0)).toBe(true);
  responding.acknowledge();
  expect(responding.shouldSend(29)).toBe(false);
  expect(responding.shouldSend(30)).toBe(true);
});
test("startup stop does not enqueue a world save before the world is ready",()=>{
  expect(buildGracefulStopCommands(false)).toEqual(["stop"]);
  expect(buildGracefulStopCommands(true)).toEqual(["save-all flush","stop"]);
});
