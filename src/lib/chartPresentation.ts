import type { TimeSeriesPanelSeries } from '../components/panels/types'

/** Shorten a common one-label Prometheus grouping only when it stays unambiguous. */
export function seriesLabels(names: string[]): string[] {
  const parts = names.map(name => /^\{([a-zA-Z_]\w*)="([^"\\]+)"\}$/.exec(name))
  if (!parts[0] || !parts.every(part => part && part[1] === parts[0]![1])) return names
  return parts.map(part => part![2]!)
}

export function summarizePoints(points: TimeSeriesPanelSeries['points']) {
  let min = Infinity, max = -Infinity, sum = 0, count = 0, lastTime = -Infinity
  let last: number | null = null
  for (const [time, value] of points) {
    if (!Number.isFinite(time) || !Number.isFinite(value)) continue
    if (time >= lastTime) { last = value; lastTime = time }
    min = Math.min(min, value)
    max = Math.max(max, value)
    sum += value
    count++
  }
  return { last, min: count ? min : null, max: count ? max : null, mean: count ? sum / count : null }
}

/** Choose human-readable divisions, keeping zero and both extremes visible. */
export function valueScale(low: number, high: number, height: number, whole = false) {
  if (!Number.isFinite(high - low) || high <= low) return { min: 0, max: 1, ticks: [0, 1] }
  const divisions = Math.max(2, Math.min(8, Math.floor(height / 34)))
  const raw = (high - low) / divisions
  const magnitude = 10 ** Math.floor(Math.log10(raw))
  const multiple = [1, 2, 2.5, 5, 10].find(m => m * magnitude >= raw) ?? 10
  const step = whole ? Math.ceil(multiple * magnitude) : multiple * magnitude
  if (!step || !Number.isFinite(step)) return { min: low, max: high, ticks: [low, high] }
  const first = Math.floor(low / step)
  const end = Math.ceil(high / step)
  const ticks = Array.from({ length: end - first + 1 }, (_, i) => Number(((first + i) * step).toPrecision(12)))
  return { min: ticks[0]!, max: ticks[ticks.length - 1]!, ticks }
}

const intervals = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200,
  10_800, 14_400, 21_600, 43_200, 86_400, 172_800, 604_800, 1_209_600, 2_592_000]

/** Use wall-clock boundaries so ticks stay put across refreshes of a rolling window. */
export function timeDivisions(from: number, to: number, width: number) {
  const span = to - from
  if (!Number.isFinite(span) || span <= 0) return []
  const spacing = span >= 86400 ? 110 : span < 600 ? 84 : 65
  const minStep = span / Math.max(1, Math.min(100, Math.floor(width / spacing)))
  const step = intervals.find(n => n >= minStep) ?? Math.ceil(minStep / 86400) * 86400
  const offset = new Date(from * 1000).getTimezoneOffset() * 60
  const first = Math.ceil((from - offset) / step) * step + offset
  const times = []
  for (let i = 0; i <= 100 && first + i * step <= to; i++) times.push(first + i * step)
  if (!times.length) times.push(from)
  return times.map(t => ({ t, seconds: step < 60, dayOnly: step >= 86400 }))
}

export function toggleSeries(selected: number[], index: number, count: number, multi: boolean) {
  // An empty selection means "all". Never leave the user with a blank plot.
  if (!multi) return selected.length === 1 && selected[0] === index ? [] : [index]
  const visible = new Set(selected.length ? selected : Array.from({ length: count }, (_, i) => i))
  if (visible.has(index)) visible.delete(index)
  else visible.add(index)
  return visible.size === count ? [] : [...visible]
}

export const formatSample = new Intl.NumberFormat(undefined, {
  maximumSignificantDigits: 4, useGrouping: true,
})
