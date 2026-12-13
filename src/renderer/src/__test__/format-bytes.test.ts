import { expect, test } from "vitest";
import { formatBytes } from "../utils/format-bytes";
test("formats storage values and changes in appropriate units", () => {
  expect(formatBytes(239167055)).toBe("228.1 MB");
  expect(formatBytes(1048576)).toBe("1 MB");
  expect(formatBytes(1536)).toBe("1.5 KB");
  expect(formatBytes(1.5 * 1024 ** 3)).toBe("1.5 GB");
  expect(formatBytes(0)).toBe("0 B");
  expect(formatBytes(NaN)).toBe("—");
});
