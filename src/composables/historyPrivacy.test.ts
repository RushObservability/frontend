import { afterEach, beforeEach, expect, it, vi } from 'vitest'

let storage: Map<string, string>
beforeEach(() => {
  vi.resetModules()
  storage = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  })
})
afterEach(() => vi.unstubAllGlobals())

const unsafeQueries = [
  { name: 'sensitive field', query: { filters: [{ field: 'password', value: 'fake-secret' }] } },
  { name: 'bare Rush query key', query: { search: 'rush_qry_' + 'a'.repeat(64) } },
  { name: 'bare Rush ingest key', query: { search: 'rush_ing_' + 'b'.repeat(64) } },
  { name: 'bare GitHub token', query: { search: 'ghp_' + 'c'.repeat(36) } },
  { name: 'bare GitHub fine-grained token', query: { search: 'github_pat_' + 'd'.repeat(22) + '_' + 'e'.repeat(59) } },
  { name: 'bare Stripe key', query: { search: 'sk_live_' + 's'.repeat(24) } },
]

it.each(['history', 'saved'].flatMap(kind => unsafeQueries.map(({ name, query }) => ({ kind, name, query }))))('scrubs $name from $kind on load and rejects new entries', async ({ kind, query: unsafe }) => {
  const { setStorageUserId, tenantScopedStorageKey } = await import('./storageScope')
  const { effectScope, nextTick } = await import('vue')
  setStorageUserId('audit-user')
  const key = tenantScopedStorageKey(kind === 'history' ? 'test-history' : 'rush_saved_queries', 'default')!
  const safe = { id: 'safe', name: 'Errors', filters: [], query: { search: 'status=500' } }
  storage.set(key, JSON.stringify([safe, { id: 'unsafe', ...unsafe, query: unsafe }]))
  const scope = effectScope()
  const { useQueryHistory } = await import('./useQueryHistory')
  const { useSavedQueries } = await import('./useSavedQueries')
  if (kind === 'history') {
    scope.run(() => {
      const history = useQueryHistory('test-history')
      expect(history.entries.value.map(entry => entry.id)).toEqual(['safe'])
      history.push(unsafe)
      expect(history.entries.value).toHaveLength(1)
    })
  } else {
    // Signed out, so saved queries stay in this browser.
    const saved = scope.run(() => useSavedQueries())!
    expect(saved.queries.value.map(entry => entry.id)).toEqual(['safe'])
    expect(await saved.save({ name: 'Unsafe', filters: [], ...unsafe } as never)).toBe(false)
  }
  await nextTick()
  expect(JSON.parse(storage.get(key)!)).toEqual([safe])
  scope.stop()
})

it.each(['history', 'saved'])('checks %s entries again before writing changed objects to disk', async kind => {
  const { setStorageUserId, tenantScopedStorageKey } = await import('./storageScope')
  const { effectScope, nextTick } = await import('vue')
  setStorageUserId('audit-user')
  const key = tenantScopedStorageKey(kind === 'history' ? 'test-history' : 'rush_saved_queries', 'default')!
  const scope = effectScope()
  const credential = 'rush_qry_' + 'a'.repeat(64)
  if (kind === 'history') {
    const { useQueryHistory } = await import('./useQueryHistory')
    const history = scope.run(() => useQueryHistory<{ search: string }>('test-history'))!
    history.push({ search: 'status=500' })
    await nextTick()
    expect(JSON.parse(storage.get(key)!)).toHaveLength(1)
    history.entries.value[0]!.query.search = credential
  } else {
    const { useSavedQueries } = await import('./useSavedQueries')
    const saved = scope.run(() => useSavedQueries())!
    expect(await saved.save({ name: 'Errors', filters: [], search: 'status=500', groupBy: '', timePreset: 15 })).toBe(true)
    await nextTick()
    expect(JSON.parse(storage.get(key)!)).toHaveLength(1)
    saved.queries.value[0]!.search = credential
  }
  await nextTick()
  expect(JSON.parse(storage.get(key)!)).toEqual([])
  scope.stop()
})
