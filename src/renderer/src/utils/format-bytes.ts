/** Format binary-scaled file sizes consistently in the existing UI's B/KB/MB/GB units. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—"
  const units = ["B", "KB", "MB", "GB", "TB"]
  let value = bytes
  let i = 0
  while (value >= 1024 && i < units.length - 1) { value /= 1024; i++ }
  const digits = i === 0 ? 0 : i < 3 ? 1 : 2
  return Number(value.toFixed(digits)) + " " + units[i]
}
