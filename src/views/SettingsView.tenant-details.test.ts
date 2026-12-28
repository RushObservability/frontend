import { afterEach, expect, it, vi } from 'vitest'
import { useApi } from '../composables/useApi'

afterEach(() => vi.unstubAllGlobals())

it('requests administrative detail only when the caller opts in', async () => {
  const fetch = vi.fn(async (_url: string) => Response.json({ tenants: [], users: [] }))
  vi.stubGlobal('fetch', fetch)
  const api = useApi()
  await api.listTenants()
  await api.listUsers()
  await api.listTenants({ includeDetails: true })
  await api.listUsers({ includeGroups: true })
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    '/api/v1/tenants', '/api/v1/users',
    '/api/v1/tenants?include_details=true', '/api/v1/users?include_groups=true',
  ])
})
