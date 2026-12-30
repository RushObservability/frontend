import { describe, expect, it } from 'vitest'
import { parseExploreSearch } from './logAutocomplete'
import { formatRetentionSearch, parseRetentionSearch, retentionFields, retentionOperators } from './retentionSearch'
import type { RetentionMatch } from '../types'

describe('Explore filters in retention searches', () => {
  it('shares quoted terms and comparison boundaries while Explore still accepts free text', () => {
    const search = 'service_name="checkout api" http_status_code>=500'
    expect(parseExploreSearch(search + ' failed "x=y"')).toEqual({
      filters: [{ field: 'service_name', op: '=', value: 'checkout api' }, { field: 'http_status_code', op: '>=', value: 500 }],
      search: 'failed "x=y"',
    })
    expect(parseRetentionSearch('logs', search)).toEqual({
      field: 'service_name', op: 'eq', value: 'checkout api',
      and: [{ field: 'explore', key: 'http_status_code', op: 'gte', value: '500' }],
    })
    expect(parseRetentionSearch('traces', "kubernetes.deployment=payments attributes.user.id='001'")).toEqual({
      field: 'metadata', key: 'kubernetes.deployment', op: 'eq', value: 'payments',
      and: [{ field: 'explore', key: 'attributes.user.id', op: 'eq', value: '001' }],
    })
  })

  it('reopens old policies without changing reserved keys, quoted values, or regex escapes', () => {
    for (const key of ['kubernetes.deployment', 'log.path', 'http.status_code', 'body.msg', 'service_name', "team !~'name", 'user%20id']) {
      const match: RetentionMatch = { field: 'metadata', key, op: 'eq', value: 'a "quoted" value', and: [
        { field: 'url', op: 'contains', value: '/health?check=true' },
        { field: 'explore', key: 'log.path', op: 'regex', value: '^a\\.b' },
      ] }
      const query = formatRetentionSearch(match)
      expect(retentionFields('logs', [key])).toContain(query.split('=')[0])
      expect(parseRetentionSearch('logs', query, true)).toEqual(match)
    }
    expect(parseRetentionSearch('metrics', 'metric_name=~"^node_.*"')).toEqual({ field: 'metric_name', op: 'regex', value: '^node_.*' })
  })

  it.each(['', 'message', 'service_name=api incomplete', 'service_name=api OR level=error', 'level==error',
    'service_name=', 'service_name=""', 'service_name="unfinished', 'level=error"foo"', 'service_name>=1',
    'trace_id=123 span_name=test', 'attributes.db.system=x', 'body.a*=x', 'http_status_code>=NaN',
    'http_status_code=oops', 'metadata.%=oops', 'url!=/health', 'level=ok service_name!=gateway',
  ])('refuses incomplete or unsupported Keep search %s', query => {
    expect(() => parseRetentionSearch('logs', query, true)).toThrow()
  })

  it('restricts comparisons by signal and policy', () => {
    expect(parseRetentionSearch('logs', 'http.status_code>=500')).toEqual({ field: 'explore', key: 'http_status_code', op: 'gte', value: '500' })
    expect(retentionOperators('logs', 'service_name', false)).toContain('!=')
    expect(retentionOperators('logs', 'service_name', true)).not.toContain('!=')
    expect(retentionOperators('traces', 'duration_ns', true)).toContain('>=')
    expect(retentionOperators('metrics', 'service_name', false)).toEqual([])
    expect(() => parseRetentionSearch('metrics', 'service_name=api')).toThrow()
  })
})
