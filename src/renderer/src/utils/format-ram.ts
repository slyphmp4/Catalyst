export function formatRam(ramMB: number) {
    if (ramMB >= 1024 && ramMB % 1024 === 0) return `${ramMB / 1024} GB`
    if (ramMB >= 1024) return `${(ramMB / 1024).toFixed(1)} GB`
    return `${ramMB} MB`
}
