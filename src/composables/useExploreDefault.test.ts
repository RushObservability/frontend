import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const values = new Map<string, string>()
beforeEach(() => {
  vi.resetModules()
  values.clear()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() { return values.size },
  })
})
afterEach(() => vi.unstubAllGlobals())

describe('Explore default', () => {
  it('preserves only a valid view across sign-ins and keeps accounts separate', async () => {
    const { setStorageUserId, clearAllScopedStorage, userScopedStorageKey } = await import('./storageScope')
    const { current, save } = (await import('./useExploreDefault')).useExploreDefault()
    expect(save('logs')).toBe(false)
    setStorageUserId('alice')
    expect(current.value).toBe('global')
    expect(save('logs')).toBe(true)
    values.set(userScopedStorageKey('history')!, 'query history')
    values.set(userScopedStorageKey('explore-default', 'bob')!, 'invalid')
    setStorageUserId(null)
    clearAllScopedStorage()
    expect([...values.entries()]).toEqual([['rush:v2:alice:user:explore-default', 'logs']])
    setStorageUserId('bob')
    expect(current.value).toBe('global')
    setStorageUserId('alice')
    expect(current.value).toBe('logs')
    expect(save('apm')).toBe(true)
    setStorageUserId(null)
    clearAllScopedStorage()
    setStorageUserId('alice')
    expect(current.value).toBe('apm')
    expect(save('global')).toBe(true)
    expect(values.size).toBe(0)
  })

  it('resolves the personal choice, then the global default, then an enabled view', async () => {
    const { setStorageUserId } = await import('./storageScope')
    setStorageUserId('alice')
    const { features, loaded } = (await import('./useFeatures')).useFeatures()
    const { useExploreDefault, exploreLanding } = await import('./useExploreDefault')
    const { save } = useExploreDefault()
    const { useTenant } = await import('./useTenant')
    useTenant().loaded.value = true
    loaded.value = true
    features.value = { rum: true, explore_default: 'logs' }
    const logs = { name: 'explore', query: { mode: 'logs' } }
    expect(await exploreLanding()).toEqual(logs)
    expect(save('rum')).toBe(true)
    expect(await exploreLanding()).toEqual({ name: 'explore-rum' })
    features.value.rum = false
    expect(await exploreLanding()).toEqual(logs)
    features.value.explore_default = 'rum'
    expect(await exploreLanding()).toEqual({ name: 'explore', query: { mode: 'traces' } })
    features.value.rum = true
    expect(save('global')).toBe(true)
    expect(await exploreLanding()).toEqual({ name: 'explore-rum' })
    features.value.explore_default = 'logs'
    expect(await exploreLanding()).toEqual(logs)
  })

  it('keeps the previous default on invalid choices or failed writes', async () => {
    const { setStorageUserId } = await import('./storageScope')
    setStorageUserId('alice')
    const { current, save } = (await import('./useExploreDefault')).useExploreDefault()
    expect(save('rum')).toBe(false)
    expect(save('unknown')).toBe(false)
    localStorage.setItem = () => { throw new Error('Storage blocked') }
    expect(save('logs')).toBe(false)
    expect(current.value).toBe('global')
  })
})
