import { describe, expect, it } from 'vitest'
import type { RumSessionSummary } from '../types'
import {
  markSessionWatched,
  mergeSessionLists,
  sessionsRequests,
  sessionStateFromQuery,
  sessionStateToQuery,
  watchedSessions,
} from './rumSessions'

const range = { from: '2026-12-18T00:00:00Z', to: '2026-12-18T01:00:00Z' }

function session(id: string, frustration: number, errors: number, start = '2026-12-18 00:10:00'): RumSessionSummary {
  return { session_id: id, frustration_count: frustration, error_count: errors, start } as RumSessionSummary
}

describe('session filter state', () => {
  it('reads filters, flags and sort from the URL and ignores junk', () => {
    const state = sessionStateFromQuery({ user: ' u-1 ', browser: 'Chrome', has_error: '1', has_replay: 'yes', sort: 'errors', t: '60', page: '' })
    expect(state).toEqual({ values: { user: 'u-1', browser: 'Chrome' }, flags: { has_error: true }, sort: 'errors', preset: '' })
    expect(sessionStateFromQuery({ sort: 'drop table' }).sort).toBe('recent')
  })

  it('round-trips through the URL and keeps keys it does not own', () => {
    const state = sessionStateFromQuery({ page: '/checkout', has_frustration: '1', sort: 'duration' })
    const query = sessionStateToQuery(state, { t: '180', user: 'stale', sort: 'errors' })
    expect(query).toEqual({ t: '180', page: '/checkout', has_frustration: '1', sort: 'duration' })
    expect(sessionStateFromQuery(query as never)).toEqual(state)
    expect(sessionStateToQuery({ values: {}, flags: {}, sort: 'recent', preset: 'frustration' })).toEqual({ preset: 'frustration' })
  })

  it('builds one request with row filters, flags, sort and paging', () => {
    const state = sessionStateFromQuery({ page: '/cart', country: 'DE', has_replay: '1', sort: 'activity' })
    expect(sessionsRequests('shop', state, range, 2, 50)).toEqual([{
      app_name: 'shop',
      time_range: range,
      filters: [
        { field: 'AppName', op: '=', value: 'shop' },
        { field: 'PagePath', op: '=', value: '/cart' },
        { field: 'Country', op: '=', value: 'DE' },
      ],
      sort: 'activity',
      limit: 50,
      offset: 100,
      has_replay: true,
    }])
  })

  it('asks for frustration OR errors in the preset and merges the answers', () => {
    const requests = sessionsRequests('shop', { values: {}, flags: {}, sort: 'recent', preset: 'frustration' }, range, 3, 25)
    expect(requests.map(r => [r.sort, r.offset, r.has_frustration, r.has_error])).toEqual([
      ['frustration', 0, true, undefined],
      ['frustration', 0, undefined, true],
    ])
    const merged = mergeSessionLists([
      [session('a', 5, 0), session('b', 1, 1)],
      [session('b', 1, 1), session('c', 0, 7), session('d', 0, 7, '2026-12-18 00:20:00')],
    ], 3)
    expect(merged.map(s => s.session_id)).toEqual(['a', 'b', 'd'])
  })
})

describe('watched sessions', () => {
  function memoryStorage() {
    const data = new Map<string, string>()
    return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v) } }
  }

  it('remembers watched ids per storage key', () => {
    const storage = memoryStorage()
    markSessionWatched('s1', storage, 'k')
    markSessionWatched('s2', storage, 'k')
    markSessionWatched('s1', storage, 'k')
    expect([...watchedSessions(storage, 'k')]).toEqual(['s2', 's1'])
    expect(watchedSessions(storage, 'other').size).toBe(0)
  })

  it('does nothing without a signed-in key and tolerates corrupt storage', () => {
    const storage = memoryStorage()
    markSessionWatched('s1', storage, null)
    expect(watchedSessions(storage, null).size).toBe(0)
    storage.setItem('k', '{not json')
    expect(watchedSessions(storage, 'k').size).toBe(0)
    storage.setItem('k', JSON.stringify(['ok', 3]))
    expect([...watchedSessions(storage, 'k')]).toEqual(['ok'])
  })
})
