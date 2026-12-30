import { describe, expect, it } from 'vitest'
import { canShareQuery, publicQueryParams } from './queryUrl'

describe('query URL privacy', () => {
  it.each([
    { q: 'password=fixture-value' },
    { q: 'Authorization: Bearer fixture-value' },
    { q: 'sk_live_' + 's'.repeat(24) },
    { q: 'http_requests_total{api_key="fixture-value"}' },
    { filters: JSON.stringify([{ field: 'attributes.password', op: '=', value: 'fixture-value' }]) },
    { alert_scope: JSON.stringify({ query: { search: 'token=fixture-value' } }) },
    { q: ['service_name=gateway', 'secret=fixture-value'] },
  ])('omits sensitive parameters and prevents sharing: %j', sensitive => {
    const params = { ...sensitive, mode: 'logs', from: '2026-12-18T00:00:00Z', log_view: 'team-errors' }
    expect(canShareQuery(params)).toBe(false)
    expect(publicQueryParams(params)).toEqual({ mode: 'logs', from: '2026-12-18T00:00:00Z', log_view: 'team-errors' })
    expect(params).toMatchObject(sensitive)
  })

  it('preserves ordinary searches and link preferences', () => {
    const params = { q: 'service_name=gateway status=500', mode: 'logs', group: 'service_name', filters: '[{"field":"service_name","value":"gateway"}]', t: '15', tab: 'table' }
    expect(canShareQuery(params)).toBe(true)
    expect(publicQueryParams(params)).toEqual(params)
  })
})
