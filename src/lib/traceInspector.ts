import type { RushEvent, SpanNode, TraceResponse } from '../types'
import { isErrorStatus } from './spanStatus'
import { flattenSpans, parseTraceTimestamp, spanOperation } from './traceWaterfall'

export type TraceTab = 'overview' | 'attributes' | 'events' | 'metrics' | 'context'

export function indexTrace(trace: TraceResponse | null) {
  const spans = flattenSpans(trace?.spans ?? [])
  const byId = new Map(spans.map(span => [span.span_id, span]))
  const entry = spans.find(s => !s.parent_span_id || s.parent_span_id === '0000000000000000') ?? trace?.spans?.[0]
  return { spans, byId, entry }
}

const statusLabels: Record<number, string> = {
  200: 'OK', 201: 'Created', 202: 'Accepted', 204: 'No Content', 301: 'Moved Permanently',
  302: 'Found', 304: 'Not Modified', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden',
  404: 'Not Found', 405: 'Method Not Allowed', 408: 'Request Timeout', 409: 'Conflict',
  422: 'Unprocessable Content', 429: 'Too Many Requests', 500: 'Internal Server Error',
  502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout',
}
export function statusText(span: SpanNode) {
  const code = span.http_status_code
  if (!code) return 'Error'
  if (code < 400 && isErrorStatus(span.status)) return code + ' · Span error'
  return [code, statusLabels[code]].filter(Boolean).join(' ')
}

export function nearestMinute(times: number[], target: number) {
  return times.reduce((best, time, index) =>
    Math.abs(time - target) < Math.abs(times[best]! - target) ? index : best, 0)
}

export function readFields(json?: string): Record<string, unknown> {
  if (!json) return {}
  try {
    const value = JSON.parse(json)
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch { /* A malformed payload must not hide the rest of the span. */ }
  return {}
}

export interface TraceEvent {
  id: string
  service: string
  operation: string
  timeUs: number
  message: string
  level: string
  fields: Record<string, unknown>
}

export function collectTraceEvents(spans: SpanNode[], row: RushEvent | null): TraceEvent[] {
  const events: TraceEvent[] = []
  const seen = new Set<string>()
  function append(span: SpanNode, timeUs: number, name: string, fields: Record<string, unknown>, inline = false) {
    const message = String(fields['log.message'] || fields['exception.message'] || name)
    const level = String(fields['log.level'] || fields['log.severity'] || (fields['exception.message'] ? 'error' : '')).toLowerCase()
    // The search result and trace API can both carry the same event, at different precisions.
    if (row?.event_names?.length && span.span_id === row.span_id) {
      const key = JSON.stringify([Math.round(timeUs / 1000), name, message])
      if (inline && seen.has(key)) return
      seen.add(key)
    }
    events.push({ id: span.span_id, service: span.service_name, operation: spanOperation(span), timeUs, message, level, fields })
  }
  for (const span of spans) {
    for (const event of span.events ?? []) {
      append(span, parseTraceTimestamp(event.timestamp), event.name, event.attributes ?? {})
    }
  }
  if (row?.event_names?.length) {
    const span = rowSpan(row)
    row.event_names.forEach((name, i) => {
      append(span, (row.event_timestamps?.[i] || row.timestamp) / 1000, name, readFields(row.event_attributes?.[i]), true)
    })
  }
  return events.sort((a, b) => a.timeUs - b.timeUs)
}

// Search results remain inspectable if the rest of a trace has expired.
export function rowSpan(row: RushEvent): SpanNode {
  const date = new Date(row.timestamp / 1e6)
  return {
    ...row, timestamp: Number.isFinite(date.getTime()) ? date.toISOString() : '',
    attributes: readFields(row.attributes), children: [], events: [],
  }
}
