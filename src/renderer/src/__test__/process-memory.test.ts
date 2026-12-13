// @vitest-environment node
import { expect, test } from "vitest";
import { getProcessMemoryMB, parseProcessMemory, parseTasklistMemory } from "../../../main/lib/process-memory";
test("validates invariant byte and KiB samples", () => {
  expect(parseProcessMemory("104857600\r\n","bytes")).toBe(100);
  expect(parseProcessMemory(" 204800\n","kib")).toBe(200);
  expect(parseProcessMemory("error 1048576","bytes")).toBeNull();
  expect(parseProcessMemory("0","bytes")).toBeNull();
});
test("handles localized tasklist CSV without confusing another PID", () => {
  expect(parseTasklistMemory('"java.exe","1234","Console","1","123,456 K"',1234)).toBe(121);
  expect(parseTasklistMemory('"java.exe","1234","Console","1","123.456 K"',1234)).toBe(121);
  expect(parseTasklistMemory('"java.exe","1234","Console","1","123 456 КБ"',1234)).toBe(121);
  expect(parseTasklistMemory('"java.exe","1234","Console","1","123,456 K"',5678)).toBeNull();
});
test("reads actual resident memory of the current process on the CI operating system", async () => {
  const actual = await getProcessMemoryMB(process.pid);
  expect(actual).not.toBeNull();
  expect(actual!).toBeGreaterThan(0);
  expect(await getProcessMemoryMB(-1)).toBeNull();
}, 20000);
