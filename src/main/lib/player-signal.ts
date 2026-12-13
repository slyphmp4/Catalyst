export type PlayerSignal = { kind: "join" | "leave"; name: string } | { kind: "list"; count: number; capacity: number; names: string[] };

export function parsePlayerSignal(line: string): PlayerSignal | null {
  const clean = line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").replace(/§[0-9a-fk-or]/gi, "").trim();
  const match = /^\[[^\r\n]+\bINFO\]:\s+(.*)$/.exec(clean);
  if (!match) return null;
  const message = match[1];
  const event = /^(?:System chat:\s+)?([A-Za-z0-9_]{1,16}) (joined|left) the game$/.exec(message);
  if (event) return { kind: event[2] === "joined" ? "join" : "leave", name: event[1] };
  const list = /^There are (\d+) of a max of (\d+) players online:\s*(.*)$/i.exec(message);
  if (!list) return null;
  const count = Number(list[1]), capacity = Number(list[2]);
  if (!Number.isSafeInteger(count) || !Number.isSafeInteger(capacity) || count > 1000000 || capacity > 1000000) return null;
  const names = list[3].split(",").map(n => n.trim()).filter(n => /^[A-Za-z0-9_]{1,16}$/.test(n));
  return { kind: "list", count, capacity, names: [...new Set(names)] };
}

export function applyPlayerSignal(stats: { playerCount: number; maxPlayers: number; onlinePlayers: string[] }, signal: PlayerSignal): boolean {
  const before = stats.playerCount, max = stats.maxPlayers;
  if (signal.kind === "list") {
    stats.playerCount = signal.count;
    stats.maxPlayers = signal.capacity;
    stats.onlinePlayers = signal.names;
  } else if (signal.kind === "join" && !stats.onlinePlayers.includes(signal.name)) {
    stats.onlinePlayers = [...stats.onlinePlayers, signal.name];
    stats.playerCount = Math.max(stats.onlinePlayers.length, stats.playerCount + 1);
  } else if (signal.kind === "leave" && stats.onlinePlayers.includes(signal.name)) {
    stats.onlinePlayers = stats.onlinePlayers.filter(n => n !== signal.name);
    stats.playerCount = Math.max(stats.onlinePlayers.length, stats.playerCount - 1);
  }
  return before !== stats.playerCount || max !== stats.maxPlayers;
}
