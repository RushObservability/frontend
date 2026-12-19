import { describe, expect, it } from 'vitest'
import { seriesLabels, summarizePoints, timeDivisions, toggleSeries, valueScale } from './chartPresentation'

describe('chart legend', () => {
  it('shortens only identical one-label groupings and keeps ambiguous identities intact', () => {
    expect(seriesLabels(['{service="api"}', '{service="worker"}'])).toEqual(['api', 'worker'])
    for (const names of [['{pod="api"}', '{service="api"}'], ['{pod="api",host="x"}'], ['{pod="a\\"b"}'], ['cpu', 'ram'], []]) {
      expect(seriesLabels(names)).toEqual(names)
    }
  })

  it('keeps zero, negative and out-of-order values, and ignores gaps', () => {
    expect(summarizePoints([[8, 0], [2, 8], [4, -2], [9, NaN], [NaN, 21]])).toEqual({ last: 0, min: -2, max: 8, mean: 2 })
    expect(summarizePoints([[1, Infinity]])).toEqual({ last: null, min: null, mean: null, max: null })
  })

  it('isolates, compares and restores without leaving a blank plot', () => {
    expect(toggleSeries([], 1, 3, false)).toEqual([1])
    expect(toggleSeries([1], 1, 3, false)).toEqual([])
    expect(toggleSeries([], 1, 3, true)).toEqual([0, 2])
    expect(toggleSeries([0], 2, 3, true)).toEqual([0, 2])
    expect(toggleSeries([0, 2], 1, 3, true)).toEqual([])
    expect(toggleSeries([1], 1, 3, true)).toEqual([])
  })
})

describe('chart divisions', () => {
  it('keeps signed samples in range, rounds bounds outward, and uses unique whole count ticks', () => {
    expect(valueScale(-2.7, 6.9, 180).ticks).toEqual([-4, -2, 0, 2, 4, 6, 8])
    expect(valueScale(0, 1, 300, true).ticks).toEqual([0, 1])
    expect(valueScale(0, 0, 0).ticks).toEqual([0, 1])
    expect(valueScale(0, .0009, 160).ticks).toEqual([0, .00025, .0005, .00075, .001])
  })

  it('places more ticks on wider charts and keeps them on the same clock boundaries after refresh', () => {
    const start = new Date(2026, 4, 22, 13, 0, 15).getTime() / 1000
    const times = timeDivisions(start, start + 3600, 600)
    expect(times.length).toBeGreaterThan(timeDivisions(start, start + 3600, 210).length)
    expect(times).toEqual(timeDivisions(start + 10, start + 3610, 600))
    expect(times.every(({ t }) => t >= start && t <= start + 3600 && new Date(t * 1000).getMinutes() % 10 === 0)).toBe(true)
    expect(timeDivisions(10, 10, 100)).toEqual([])
    expect(timeDivisions(start, start + 25, 600).every(tick => tick.seconds)).toBe(true)
  })
})
