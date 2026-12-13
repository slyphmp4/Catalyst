// @vitest-environment node
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  getTunnelUrl, hasNgrokTunnel, isNgrokPortReserved, startTrackedTunnel, stopNgrokTunnel
} from "../../../main/lib/ngrok-tunnels";

class Tunnel extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  kill = vi.fn(() => true);
  launch = () => this as unknown as ChildProcess;
}

let child: Tunnel;
beforeEach(() => { vi.useFakeTimers(); child = new Tunnel(); });
afterEach(() => { child.emit("close"); vi.useRealTimers(); });

test("cancelling setup prevents a late spawn and cannot remove a newer reservation", async () => {
  const launch = vi.fn(child.launch);
  const old = startTrackedTunnel("a", 25565, async () => launch);
  expect(hasNgrokTunnel("a")).toBe(true);
  expect(isNgrokPortReserved(25565)).toBe(true);
  await stopNgrokTunnel("a");
  const next = startTrackedTunnel("a", 25566, async () => child.launch);
  expect((await old).success).toBe(false);
  expect(launch).not.toHaveBeenCalled();
  expect(isNgrokPortReserved(25565)).toBe(false);
  expect(isNgrokPortReserved(25566)).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  child.emit("error", new Error("spawn failed"));
  child.emit("close", -1);
  await vi.advanceTimersByTimeAsync(200);
  expect((await next).success).toBe(false);
  expect(hasNgrokTunnel("a")).toBe(false);
});

test("handles split log lines and waits for confirmed exit, even with concurrent stops", async () => {
  const onClosed = vi.fn();
  const start = startTrackedTunnel("a", 25565, async () => child.launch, onClosed);
  await vi.advanceTimersByTimeAsync(0);
  expect((await startTrackedTunnel("a", 25565, async () => child.launch)).success).toBe(false);
  child.stdout.write("url=tcp://example.invalid:12");
  await vi.advanceTimersByTimeAsync(200);
  expect(getTunnelUrl("a")).toBeUndefined();
  child.stdout.write("345\r\n");
  await vi.advanceTimersByTimeAsync(200);
  expect(await start).toEqual({ success: true, publicUrl: "example.invalid:12345" });
  const a = stopNgrokTunnel("a"), b = stopNgrokTunnel("a");
  expect(child.kill).toHaveBeenCalledOnce();
  expect(hasNgrokTunnel("a")).toBe(true);
  child.emit("close");
  expect(await Promise.all([a,b])).toEqual([{success:true},{success:true}]);
  expect(isNgrokPortReserved(25565)).toBe(false);
  expect(onClosed).toHaveBeenCalledOnce();
});

test("retains a failed or timed-out tunnel until close and allows another stop attempt", async () => {
  const start = startTrackedTunnel("a", 25566, async () => child.launch);
  await vi.advanceTimersByTimeAsync(0);
  child.kill.mockReturnValueOnce(false);
  expect((await stopNgrokTunnel("a")).success).toBe(false);
  expect(hasNgrokTunnel("a")).toBe(true);
  const stopping = stopNgrokTunnel("a");
  await vi.advanceTimersByTimeAsync(5100);
  expect((await stopping).success).toBe(false);
  expect((await start).success).toBe(false);
  expect(isNgrokPortReserved(25566)).toBe(true);
  child.emit("close");
  expect(hasNgrokTunnel("a")).toBe(false);
});

test("reads a JSON endpoint event and does not report an invalid TCP port", async () => {
  const started = startTrackedTunnel("a", 25565, async () => child.launch);
  await vi.advanceTimersByTimeAsync(0);
  child.stdout.write('{"url":"tcp://example.invalid:99999"}\n');
  child.stdout.write('{"url": "tcp://example.invalid:1234"}\n');
  expect(await started).toEqual({ success: true, publicUrl: "example.invalid:1234" });
  child.emit("close");
  expect(getTunnelUrl("a")).toBeUndefined();
});
