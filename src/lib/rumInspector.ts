import type { RumRecord, RumSessionTrace } from '../types'
import { parseUtcTimestamp } from './utcTimestamp'
import { formatDurationMs, nsToMs } from './rumTime'

export type InspectorKind = 'event' | 'console' | 'network' | 'trace'
export type InspectorLevel = 'info' | 'warn' | 'error'

export interface InspectorItem {
  key: string
  kind: InspectorKind
  level: InspectorLevel
  /** Epoch milliseconds. */
  ts: number
  label: string
  text: string
  detail: string
  traceId: string
  stack: string
}

export const INSPECTOR_KINDS: InspectorKind[] = ['event', 'console', 'network', 'trace']
export const INSPECTOR_LEVELS: InspectorLevel[] = ['info', 'warn', 'error']

/** Event types the inspector leaves out: vitals are page-level, heatmap rows duplicate clicks. */
const SKIPPED_EVENTS = new Set(['web_vital', 'heatmap'])

const FRUSTRATION_LABELS: Record<string, string> = {
  rage_click: 'Rage click',
  dead_click: 'Dead click',
  error_click: 'Error click',
}

export function parseAttributes(raw: string | undefined): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(raw || '{}')
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

function eventItem(event: RumRecord, index: number): InspectorItem | null {
  if (SKIPPED_EVENTS.has(event.EventType)) return null
  const attrs = parseAttributes(event.Attributes)
  const item: InspectorItem = {
    key: `e${index}`,
    kind: 'event',
    level: 'info',
    ts: nsToMs(event.Timestamp),
    label: event.EventType,
    text: event.EventName || event.PagePath,
    detail: '',
    traceId: event.TraceId || '',
    stack: '',
  }
  switch (event.EventType) {
    case 'pageview':
      item.label = 'Page view'
      item.text = event.PagePath
      item.detail = event.DurationMs > 0 ? `loaded in ${formatDurationMs(event.DurationMs)}` : ''
      item.traceId = ''
      break
    case 'pageleave':
      item.label = 'Page leave'
      item.text = event.PagePath
      item.detail = [
        event.DurationMs > 0 ? `visible ${formatDurationMs(event.DurationMs)}` : '',
        typeof attrs.max_scroll_pct === 'number' ? `scrolled ${attrs.max_scroll_pct}%` : '',
      ].filter(Boolean).join(' · ')
      break
    case 'interaction':
      item.label = event.InteractionType === 'click' ? 'Click' : event.InteractionType || 'Interaction'
      item.text = event.InteractionTarget || event.EventName
      break
    case 'frustration':
      item.level = 'warn'
      item.label = FRUSTRATION_LABELS[event.InteractionType] || 'Frustration'
      item.text = event.InteractionTarget || event.EventName
      break
    case 'error':
      item.level = 'error'
      item.label = event.ErrorType || 'Error'
      item.text = event.ErrorMessage
      item.stack = event.ErrorStack
      break
    case 'console': {
      item.kind = 'console'
      const level = event.EventName
      item.level = level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'info'
      item.label = `console.${level || 'log'}`
      item.text = event.ErrorMessage
      break
    }
    case 'resource': {
      item.kind = 'network'
      const status = Number(attrs.status) || 0
      const failed = event.ErrorType === 'NetworkError'
      item.level = failed || status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info'
      item.label = String(attrs.method || 'GET').toUpperCase()
      item.text = event.EventName
      item.detail = [failed ? 'network error' : status ? String(status) : '', formatDurationMs(event.DurationMs)].filter(Boolean).join(' · ')
      break
    }
    case 'identify':
      item.label = 'Identify'
      item.text = event.UserId
      break
    case 'custom':
      item.label = 'Custom'
      break
  }
  return item
}

function traceItem(trace: RumSessionTrace, index: number): InspectorItem {
  const failed = trace.status === 'ERROR' || trace.http_status >= 500
  return {
    key: `t${index}`,
    kind: 'trace',
    level: failed ? 'error' : trace.http_status >= 400 ? 'warn' : 'info',
    ts: parseUtcTimestamp(trace.timestamp),
    label: trace.service || 'trace',
    text: trace.name,
    detail: [trace.http_status ? String(trace.http_status) : '', formatDurationMs(trace.duration_ms)].filter(Boolean).join(' · '),
    traceId: trace.trace_id,
    stack: '',
  }
}

/** One time-ordered list of the session's browser events, console, network and backend traces. */
export function buildInspector(events: RumRecord[], traces: RumSessionTrace[]): InspectorItem[] {
  const items: InspectorItem[] = []
  events.forEach((event, index) => {
    const item = eventItem(event, index)
    if (item && Number.isFinite(item.ts)) items.push(item)
  })
  traces.forEach((trace, index) => {
    const item = traceItem(trace, index)
    if (Number.isFinite(item.ts)) items.push(item)
  })
  // Stable for equal timestamps: browser events keep their order and come before the traces they started.
  return items.sort((a, b) => a.ts - b.ts)
}

export function filterInspector(items: InspectorItem[], kinds: Set<InspectorKind>, levels: Set<InspectorLevel>): InspectorItem[] {
  return items.filter(item => kinds.has(item.kind) && levels.has(item.level))
}

/** Index of the last item at or before `ts` (epoch ms) in a time-ordered list, or -1. */
export function activeItemIndex(items: InspectorItem[], ts: number): number {
  let low = 0
  let high = items.length - 1
  let found = -1
  while (low <= high) {
    const mid = (low + high) >> 1
    if (items[mid]!.ts <= ts) {
      found = mid
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return found
}
