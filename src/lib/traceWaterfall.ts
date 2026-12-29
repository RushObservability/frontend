import type { SpanNode } from '../types'
import { isErrorStatus } from './spanStatus'

/** One rendered line of the waterfall: a span, its indent, and its child count. */
export interface WaterfallRow {
  span: SpanNode
  depth: number
  childCount: number
}

/** Grid lines and time labels, as percentages across the bar column. */
export const WATERFALL_TICKS = [0, 25, 50, 75, 100]

/** Service line colours, indexed by the trace's service order. */
export const SERVICE_COLORS = [
  '#3b82f6', '#47b881', '#5b8dd9', '#9b7dd4',
  '#e5584f', '#06b6d4', '#84cc16', '#f97316',
]

export function serviceColor(name: string, services: readonly string[] | undefined): string {
  if (!services) return SERVICE_COLORS[0]!
  const index = services.indexOf(name)
  return SERVICE_COLORS[(index >= 0 ? index : 0) % SERVICE_COLORS.length]!
}

/**
 * Parse "YYYY-MM-DD HH:MM:SS.nnnnnnnnn" into microseconds since the epoch.
 *
 * Microseconds rather than nanoseconds: nanoseconds since 1970 exceed JS's safe
 * integer range, microseconds stay exact for roughly another 285 years.
 */
export function parseTraceTimestamp(ts: string): number {
  const m = ts.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})\.?(\d*)/)
  if (!m) return 0
  const epochMs = new Date(`${m[1]}T${m[2]}Z`).getTime()
  if (Number.isNaN(epochMs)) return 0
  const frac = (m[3] || '0').padEnd(6, '0').slice(0, 6)
  return epochMs * 1000 + parseInt(frac, 10)
}

/** Start-time order, parsing each timestamp once instead of once per comparison. */
function byStartTime(spans: readonly SpanNode[]): SpanNode[] {
  return spans
    .map(span => ({ span, start: parseTraceTimestamp(span.timestamp) }))
    .sort((a, b) => a.start - b.start)
    .map(({ span }) => span)
}

/** Depth-first span list in start order, ignoring collapse state. */
export function flattenSpans(spans: readonly SpanNode[]): SpanNode[] {
  const flat: SpanNode[] = []
  function walk(nodes: readonly SpanNode[]) {
    for (const node of nodes) {
      flat.push(node)
      if (node.children?.length) walk(node.children)
    }
  }
  walk(spans)
  return byStartTime(flat)
}

/** Visible rows, honouring collapsed branches. Children sort by start time. */
export function buildWaterfallRows(
  roots: readonly SpanNode[],
  collapsed: ReadonlySet<string>,
): WaterfallRow[] {
  const rows: WaterfallRow[] = []
  function walk(spans: readonly SpanNode[], depth: number) {
    for (const span of byStartTime(spans)) {
      const children = span.children ?? []
      rows.push({ span, depth, childCount: children.length })
      if (children.length && !collapsed.has(span.span_id)) walk(children, depth + 1)
    }
  }
  walk(roots, 0)
  return rows
}

export interface TraceWindow {
  from: number
  to: number
}

/** Relative nanoseconds; subtract epoch timestamps before converting to ns. */
export function spanTraceWindow(span: SpanNode, originUs: number): TraceWindow {
  const from = Math.max(0, (parseTraceTimestamp(span.timestamp) - originUs) * 1000)
  return { from, to: from + Math.max(0, span.duration_ns) }
}

export function clipTraceWindow(span: TraceWindow, range: TraceWindow): TraceWindow | null {
  const from = Math.max(span.from, range.from)
  const to = Math.min(span.to, range.to)
  if (to < from || (to === from && span.to > span.from)) return null
  return { from, to }
}

export function isSpanError(span: SpanNode): boolean {
  return isErrorStatus(span.status) || span.http_status_code >= 400
}

/**
 * One insight line per failing service, method, path and status, in the order
 * first seen, with a count when it repeats. A trace can hold thousands of
 * failing spans, so lines past `limit` are folded into one closing count.
 */
export function errorSpanInsights(spans: readonly SpanNode[], limit = 10): string[] {
  const counts = new Map<string, number>()
  for (const span of spans) {
    if (!isSpanError(span)) continue
    const result = span.http_status_code ? 'returned ' + span.http_status_code : 'failed'
    const text = `Error in ${span.service_name}: ${spanOperation(span)} ${result}`
    counts.set(text, (counts.get(text) ?? 0) + 1)
  }
  const groups = [...counts]
  const lines = groups.slice(0, limit).map(([text, count]) => count > 1 ? `${text} (${count.toLocaleString()} spans)` : text)
  const hidden = groups.slice(limit).reduce((sum, [, count]) => sum + count, 0)
  if (hidden) lines.push(`${hidden.toLocaleString()} more failing ${hidden === 1 ? 'span' : 'spans'} not listed`)
  return lines
}

/** Human label for a span: HTTP route, else its name attribute, else a short id. */
export function spanOperation(span: SpanNode): string {
  if (span.http_method || (span.http_path && span.http_path !== '/')) return `${span.http_method} ${span.http_path}`.trim()
  const name = span.span_name || span.attributes?.['name']
  return typeof name === 'string' && name ? name : span.http_path || span.span_id.slice(0, 8)
}

export function formatSpanDuration(ns: number): string {
  if (ns < 1_000_000) return `${(ns / 1_000).toFixed(0)}µs`
  if (ns < 1_000_000_000) return `${(ns / 1_000_000).toFixed(1)}ms`
  return `${(ns / 1_000_000_000).toFixed(2)}s`
}

export function durationClass(ns: number): string {
  if (ns >= 1_000_000_000) return 'dur-slow'
  if (ns >= 500_000_000) return 'dur-warn'
  if (ns >= 100_000_000) return 'dur-med'
  return 'dur-fast'
}

export function spanStatusClass(status: string, code: number): string {
  if (isErrorStatus(status) || code >= 500) return 'status-error'
  if (code >= 400) return 'status-warning'
  return 'status-ok'
}

const NOISE_ATTR_KEYS = new Set(['name', 'http.method', 'http.route', 'http.target', 'http.url'])

/** Span attributes worth showing, minus values already rendered in the row. */
export function displayableSpanAttrs(span: SpanNode): Record<string, unknown> {
  const attrs = (span.attributes && typeof span.attributes === 'object')
    ? span.attributes as Record<string, unknown>
    : {}
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(attrs)) {
    if (!NOISE_ATTR_KEYS.has(key) && value !== '' && value !== undefined) out[key] = value
  }
  return out
}
