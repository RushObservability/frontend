import { describe, expect, it } from 'vitest'
import type { RushEvent } from '../types'
import { collectTraceEvents, rowSpan, statusText } from './traceInspector'

const row: RushEvent = {
  timestamp: Date.UTC(2026, 11, 29) * 1e6, trace_id: 't', span_id: 's', parent_span_id: '',
  service_name: 'gateway', service_version: '', host_name: '', environment: '', http_method: 'DELETE',
  http_path: '/articles/:id', http_status_code: 403, status: 'ERROR', duration_ns: 5000, attributes: '{bad',
  event_names: ['warning', 'log'], event_attributes: ['{"log.message":"denied"}', '{bad'],
  event_timestamps: [Date.UTC(2026, 11, 29) * 1e6 + 150000, Date.UTC(2026, 11, 29) * 1e6 + 9000000],
  link_trace_ids: [], link_span_ids: [],
}

describe('trace inspector', () => {
  it('merges the two timestamp formats and preserves distinct messages and inline-only events', () => {
    const span = rowSpan(row)
    expect(span.attributes).toEqual({})
    span.events = ['denied', 'another event'].map(message => ({
      name: 'warning', timestamp: '2026-12-29 00:00:00.000150128', attributes: { 'log.message': message },
    }))
    expect(collectTraceEvents([span], row).map(e => e.message)).toEqual(['denied', 'another event', 'log'])
    expect(collectTraceEvents([], row).map(e => e.message)).toEqual(['denied', 'log'])
  })

  it('does not label a failed span as OK when HTTP succeeded', () => {
    expect(statusText(rowSpan(row))).toBe('403 Forbidden')
    expect(statusText(rowSpan({ ...row, http_status_code: 200 }))).toBe('200 · Span error')
    expect(statusText(rowSpan({ ...row, http_status_code: 0 }))).toBe('Error')
  })
})
