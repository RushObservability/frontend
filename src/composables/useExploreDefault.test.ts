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
    expect(current.value).toBe('apm')
    expect(save('logs')).toBe(true)
    values.set(userScopedStorageKey('history')!, 'query history')
    values.set(userScopedStorageKey('explore-default', 'bob')!, 'invalid')
    setStorageUserId(null)
    clearAllScopedStorage()
    expect([...values.entries()]).toEqual([['rush:v2:alice:user:explore-default', 'logs']])
    setStorageUserId('bob')
    expect(current.value).toBe('apm')
    setStorageUserId('alice')
    expect(current.value).toBe('logs')
    expect(save('apm')).toBe(true)
    expect(values.size).toBe(0)
  })

  it('keeps the previous default on invalid choices or failed writes', async () => {
    const { setStorageUserId } = await import('./storageScope')
    setStorageUserId('alice')
    const { current, save } = (await import('./useExploreDefault')).useExploreDefault()
    expect(save('rum')).toBe(false)
    expect(save('unknown')).toBe(false)
    localStorage.setItem = () => { throw new Error('Storage blocked') }
    expect(save('logs')).toBe(false)
    expect(current.value).toBe('apm')
  })
})
