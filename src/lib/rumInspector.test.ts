import { describe, expect, it } from 'vitest'
import type { RumRecord, RumSessionTrace } from '../types'
import { activeItemIndex, buildInspector, filterInspector, type InspectorKind, type InspectorLevel } from './rumInspector'
import { parseStackTrace } from './rumStack'

const t0 = 1_700_000_000_000

function event(offsetMs: number, fields: Partial<RumRecord>): RumRecord {
  return { Timestamp: (t0 + offsetMs) * 1e6, Attributes: '', DurationMs: 0, TraceId: '', ...fields } as RumRecord
}

const events: RumRecord[] = [
  event(0, { EventType: 'pageview', PagePath: '/home', DurationMs: 820, TraceId: 'unused' }),
  event(100, { EventType: 'web_vital', VitalName: 'LCP' }),
  event(1500, { EventType: 'interaction', InteractionType: 'click', InteractionTarget: 'button#buy' }),
  event(1500, { EventType: 'heatmap', InteractionType: 'click' }),
  event(1600, { EventType: 'resource', EventName: 'https://api.example.com/cart', DurationMs: 240, TraceId: 'abc', Attributes: '{"method":"post","status":503,"url_path":"/cart"}' }),
  event(1700, { EventType: 'console', EventName: 'warn', ErrorMessage: 'slow cart' }),
  event(1800, { EventType: 'error', ErrorType: 'TypeError', ErrorMessage: 'x is undefined', ErrorStack: 'TypeError: x\n at f (app.js:1:2)' }),
  event(2000, { EventType: 'frustration', InteractionType: 'rage_click', InteractionTarget: 'button#buy' }),
  event(2500, { EventType: 'resource', EventName: 'https://api.example.com/x', ErrorType: 'NetworkError', DurationMs: 30 }),
  event(9000, { EventType: 'pageleave', PagePath: '/home', DurationMs: 9000, Attributes: '{"pageview_id":"p","max_scroll_pct":60}' }),
]
const traces: RumSessionTrace[] = [
  { trace_id: 'abc', timestamp: new Date(t0 + 1600).toISOString(), name: 'POST /cart', status: 'ERROR', http_status: 503, duration_ms: 210, service: 'cart' },
]

describe('session inspector', () => {
  const items = buildInspector(events, traces)

  it('merges events, console, network and traces in time order', () => {
    expect(items.map(i => [i.ts - t0, i.kind, i.level, i.label])).toEqual([
      [0, 'event', 'info', 'Page view'],
      [1500, 'event', 'info', 'Click'],
      [1600, 'network', 'error', 'POST'],
      [1600, 'trace', 'error', 'cart'],
      [1700, 'console', 'warn', 'console.warn'],
      [1800, 'event', 'error', 'TypeError'],
      [2000, 'event', 'warn', 'Rage click'],
      [2500, 'network', 'error', 'GET'],
      [9000, 'event', 'info', 'Page leave'],
    ])
    expect(items[0]).toMatchObject({ text: '/home', detail: 'loaded in 820ms', traceId: '' })
    expect(items[2]).toMatchObject({ detail: '503 · 240ms', traceId: 'abc' })
    expect(items[7]!.detail).toBe('network error · 30ms')
    expect(items[8]!.detail).toBe('visible 9.0s · scrolled 60%')
    expect(items[5]!.stack).toContain('at f')
  })

  it('filters by kind and level', () => {
    const kinds = new Set<InspectorKind>(['network', 'trace'])
    const levels = new Set<InspectorLevel>(['error'])
    expect(filterInspector(items, kinds, levels).map(i => i.key)).toEqual(['e4', 't0', 'e8'])
  })

  it('finds the item at the playback position', () => {
    expect(activeItemIndex(items, t0 - 1)).toBe(-1)
    expect(activeItemIndex(items, t0)).toBe(0)
    expect(activeItemIndex(items, t0 + 1650)).toBe(3)
    expect(activeItemIndex(items, t0 + 99_999)).toBe(items.length - 1)
    expect(activeItemIndex([], t0)).toBe(-1)
  })
})

describe('stack parsing', () => {
  it('reads V8 and Firefox frames', () => {
    const parsed = parseStackTrace('TypeError: boom\n    at render (https://app/assets/index.js:10:5)\n    at https://app/a.js:3:4\nonClick@https://app/b.js:7:9\n@https://app/c.js:1:1')
    expect(parsed.message).toBe('TypeError: boom')
    expect(parsed.frames).toEqual([
      { fn: 'render', file: 'https://app/assets/index.js', line: '10', col: '5' },
      { fn: '(anonymous)', file: 'https://app/a.js', line: '3', col: '4' },
      { fn: 'onClick', file: 'https://app/b.js', line: '7', col: '9' },
      { fn: '(anonymous)', file: 'https://app/c.js', line: '1', col: '1' },
    ])
  })
})
