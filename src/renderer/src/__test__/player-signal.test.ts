// @vitest-environment node
import { expect, test } from "vitest";
import { parsePlayerSignal, applyPlayerSignal } from "../../../main/lib/player-signal";
test("handles 26.3 system chat join and leave, plus older format", () => {
  const stats = { playerCount: 0, maxPlayers: 20, onlinePlayers: [] as string[] };
  for (const [line,count] of [
    ["[06:47:19 INFO]: System chat: slyph_mp4 joined the game",1],
    ["[06:47:19 INFO]: System chat: slyph_mp4 joined the game",1],
    ["[Server thread/INFO]: Other joined the game",2],
    ["[06:48:00 INFO]: System chat: slyph_mp4 left the game",1],
    ["[Server thread/INFO]: Other left the game",0],
  ] as const) {
    const signal = parsePlayerSignal(line);
    expect(signal).not.toBeNull();
    applyPlayerSignal(stats,signal!);
    expect(stats.playerCount).toBe(count);
  }
});
test("list reconciles missed events and capacity; rejects chat lookalikes", () => {
  const stats = { playerCount: 0, maxPlayers: 20, onlinePlayers: [] as string[] };
  applyPlayerSignal(stats,parsePlayerSignal("[06:47:19 INFO]: There are 2 of a max of 42 players online: Alice, Bob")!);
  expect(stats).toEqual({playerCount:2,maxPlayers:42,onlinePlayers:["Alice","Bob"]});
  expect(parsePlayerSignal("[06:47:19 INFO]: <Bob> Alice joined the game")).toBeNull();
  expect(parsePlayerSignal("[06:47:19 WARN]: Alice joined the game")).toBeNull();
  expect(parsePlayerSignal("[06:47:19 INFO]: Alice joined the game today")).toBeNull();
  applyPlayerSignal(stats,parsePlayerSignal("[06:47:19 INFO]: There are 0 of a max of 42 players online:")!);
  expect(stats.playerCount).toBe(0);
});
