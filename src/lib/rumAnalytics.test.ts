import { describe, expect, it } from 'vitest'
import { breakdownFilter, periodChange, pivotPageVitals, sameFilter } from './rumAnalytics'

describe('RUM analytics helpers', () => {
  it('turns a clicked breakdown value into a tab filter', () => {
    expect(breakdownFilter('utm_source', 'newsletter')).toEqual({ field: 'UtmSource', op: '=', value: 'newsletter' })
    expect(breakdownFilter('entry_page', '/pricing')).toEqual({ field: 'PagePath', op: '=', value: '/pricing' })
    expect(breakdownFilter('referrer_domain', 'news.example.com')).toEqual({ field: 'Referrer', op: 'LIKE', value: '%news.example.com%' })
    expect(breakdownFilter('referrer_domain', '')).toEqual({ field: 'Referrer', op: '=', value: '' })
    expect(sameFilter(breakdownFilter('os', 'iOS'), { field: 'OsName', op: '=', value: 'iOS' })).toBe(true)
  })

  it('pivots per-page vitals and accepts either value column', () => {
    expect(pivotPageVitals([
      { PagePath: '/a', VitalName: 'LCP', value: 1200 },
      { PagePath: '/a', VitalName: 'CLS', value: 0.02 },
      { page_path: '/b', VitalName: 'LCP', p75: 3100 },
      { PagePath: '/c', VitalName: 'INP', value: Number.NaN },
    ])).toEqual([
      { page: '/b', vitals: { LCP: 3100 } },
      { page: '/a', vitals: { LCP: 1200, CLS: 0.02 } },
    ])
  })

  it('describes period-over-period change', () => {
    expect(periodChange(120, 100, 'count', true)).toEqual({ label: '+20%', good: true })
    expect(periodChange(80, 100, 'count', true)).toEqual({ label: '−20%', good: false })
    expect(periodChange(0.42, 0.4, 'rate', false)).toEqual({ label: '+2 pp', good: false })
    expect(periodChange(5, 0, 'count', true)).toBeNull()
    expect(periodChange(100, 100, 'count', true)).toEqual({ label: '±0%', good: true })
  })
})
