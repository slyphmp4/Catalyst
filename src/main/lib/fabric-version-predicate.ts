// Conservative implementation of Fabric's documented version predicate subset.
// Unknown syntax fails closed; this is not a replacement for the Java loader's solver.
type Semantic = { numbers: number[]; pre: string[] | null };
function semantic(value: string): Semantic | null {
  const match = /^(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]*))?(?:\+[0-9A-Za-z.-]+)?$/.exec(value);
  if (!match) return null;
  const numbers = match[1].split(".").map(Number);
  if (numbers.length > 16 || numbers.some(n => !Number.isSafeInteger(n) || n > 2147483647)) return null;
  const pre = match[2] === undefined ? null : match[2] === "" ? [] : match[2].split(".");
  if (pre?.some(p => !p || (/^\d+$/.test(p) && !Number.isSafeInteger(Number(p))))) return null;
  return { numbers, pre };
}
function compare(a: Semantic, b: Semantic): number {
  for (let i = 0; i < Math.max(a.numbers.length, b.numbers.length); i++) {
    const diff = (a.numbers[i] ?? 0) - (b.numbers[i] ?? 0);
    if (diff) return Math.sign(diff);
  }
  if (a.pre === null || b.pre === null) return a.pre === b.pre ? 0 : a.pre === null ? 1 : -1;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i], y = b.pre[i];
    if (x === y) continue;
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const xn = /^\d+$/.test(x), yn = /^\d+$/.test(y);
    if (xn && yn) { const diff = Number(x) - Number(y); if (diff) return Math.sign(diff); continue; }
    if (xn !== yn) return xn ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}
function term(version: string, value: string): boolean {
  if (value === "*") return true;
  const match = /^(>=|<=|>|<|=|~|\^)?(.+)$/.exec(value);
  if (!match) throw new Error("Unsupported Fabric version predicate: " + value);
  const op = match[1] ?? "=", target = match[2];
  const wildcard = /^(\d+(?:\.\d+)?)\.(?:x|X|\*)$/.exec(target);
  const actual = semantic(version);
  if (wildcard) {
    if (op !== "=" || !actual) throw new Error("Unsupported Fabric wildcard predicate: " + value);
    return wildcard[1].split(".").every((n, i) => (actual.numbers[i] ?? 0) === Number(n));
  }
  if (/[|*,]/.test(target) || /(?:^|\.)[xX](?:\.|$)/.test(target)) throw new Error("Unsupported Fabric version predicate: " + value);
  const expected = semantic(target);
  if (!actual || !expected) {
    if (op === "=") return version === target;
    throw new Error("Cannot verify non-semantic Fabric version predicate: " + value);
  }
  const c = compare(actual, expected);
  switch (op) {
    case "=": return c === 0;
    case ">": return c > 0;
    case ">=": return c >= 0;
    case "<": return c < 0;
    case "<=": return c <= 0;
    case "^": return c >= 0 && actual.numbers[0] === expected.numbers[0];
    case "~": return c >= 0 && actual.numbers[0] === expected.numbers[0] && (actual.numbers[1] ?? 0) === (expected.numbers[1] ?? 0);
    default: throw new Error("Unsupported Fabric version predicate");
  }
}
export function matchesFabricVersion(version: string, predicate: string | string[]): boolean {
  const alternatives = Array.isArray(predicate) ? predicate : [predicate];
  if (!alternatives.length || alternatives.length > 64) throw new Error("Invalid Fabric version predicate");
  // Evaluate every alternative, even after a match: unsupported syntax cannot be hidden.
  return alternatives.map(value => {
    if (typeof value !== "string" || !value.trim() || value.length > 512) throw new Error("Invalid Fabric version predicate");
    return value.trim().split(/\s+/).map(item => term(version, item)).every(Boolean);
  }).some(Boolean);
}
