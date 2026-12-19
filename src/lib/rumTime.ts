// Time helpers shared by the RUM session, error and inspector views.

/** RUM record timestamps are nanoseconds since the epoch. */
export function nsToMs(ns: number | string): number {
  return Math.floor(Number(ns) / 1e6)
}

/** Parse a non-negative integer query value (`?t=` offset or `?at=` epoch ms). */
export function parseMsParam(value: unknown): number | null {
  const raw = Array.isArray(value) ? value[0] : value
  if (typeof raw !== 'string' || !/^\d{1,15}$/.test(raw)) return null
  return Number(raw)
}

/**
 * Where a session page starts playing. `?t=` is an offset into the replay;
 * `?at=` is an absolute epoch-ms time (error occurrences and RUM events link with it).
 */
export function initialOffset(query: { t?: unknown; at?: unknown }, startMs: number, totalMs: number): number {
  const clamp = (ms: number) => Math.min(Math.max(0, ms), Math.max(0, totalMs))
  const offset = parseMsParam(query.t)
  if (offset !== null) return clamp(offset)
  const at = parseMsParam(query.at)
  return at === null ? 0 : clamp(at - startMs)
}

/** Player clock: 75_000 → "1:15", 3_725_000 → "1:02:05". */
export function formatOffset(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = String(total % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

/** Compact duration: 850 → "850ms", 12_340 → "12.3s", 125_000 → "2m 5s", 3_900_000 → "1h 5m". */
export function formatDurationMs(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 60) return `${minutes}m ${Math.floor((ms % 60_000) / 1000)}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

/** Relative change in percent, or null when there is no previous value to compare with. */
export function changePct(current: number, previous: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous === 0) return null
  return ((current - previous) / previous) * 100
}
