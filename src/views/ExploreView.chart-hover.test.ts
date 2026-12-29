import { describe, expect, it } from 'vitest'
import { nearestMinute } from '../lib/traceInspector'

describe('Explore detail chart hover', () => {
  it('keeps the same cursor within a bucket and respects gaps in the service data', () => {
    const times = [0, 60_000, 240_000]
    expect(nearestMinute(times, 40_000)).toBe(1)
    expect(nearestMinute(times, 100_000)).toBe(1)
    expect(nearestMinute(times, 170_000)).toBe(2)
    expect(nearestMinute(times, -1)).toBe(0)
    expect(nearestMinute(times, 300_000)).toBe(2)
  })
})
