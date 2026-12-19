import { describe, expect, it } from 'vitest'
import { changePct, formatDurationMs, formatOffset, initialOffset, nsToMs, parseMsParam } from './rumTime'

describe('RUM time helpers', () => {
  it('formats player offsets', () => {
    expect(formatOffset(0)).toBe('0:00')
    expect(formatOffset(75_400)).toBe('1:15')
    expect(formatOffset(3_725_000)).toBe('1:02:05')
    expect(formatOffset(-5)).toBe('0:00')
  })

  it('formats durations compactly', () => {
    expect(formatDurationMs(849.6)).toBe('850ms')
    expect(formatDurationMs(12_340)).toBe('12.3s')
    expect(formatDurationMs(125_000)).toBe('2m 5s')
    expect(formatDurationMs(3_900_000)).toBe('1h 5m')
    expect(formatDurationMs(undefined)).toBe('—')
  })

  it('parses only non-negative integer query values', () => {
    expect(parseMsParam('1500')).toBe(1500)
    expect(parseMsParam(['42', '7'])).toBe(42)
    for (const bad of ['', '-1', '1.5', '1e3', 'abc', undefined, null, 12]) expect(parseMsParam(bad)).toBeNull()
  })

  it('resolves the starting offset from ?t= or ?at=', () => {
    const start = 1_700_000_000_000
    expect(initialOffset({ t: '5000' }, start, 60_000)).toBe(5000)
    expect(initialOffset({ t: '999999' }, start, 60_000)).toBe(60_000)
    expect(initialOffset({ at: String(start + 12_000) }, start, 60_000)).toBe(12_000)
    expect(initialOffset({ at: String(start - 1) }, start, 60_000)).toBe(0)
    expect(initialOffset({ t: '100', at: String(start + 12_000) }, start, 60_000)).toBe(100)
    expect(initialOffset({ t: 'nope' }, start, 60_000)).toBe(0)
  })

  it('converts nanosecond timestamps and compares periods', () => {
    expect(nsToMs(1_700_000_000_123_456_789)).toBe(1_700_000_000_123)
    expect(changePct(120, 100)).toBeCloseTo(20)
    expect(changePct(5, 0)).toBeNull()
  })
})
