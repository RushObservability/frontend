import { expect, test } from '@playwright/test'
import { queryBody, queryReply } from './query-contract'

test('notebook polling refreshes only moving windows while Refresh runs every cell', async ({ page }) => {
  await page.clock.install()
  const from = '2026-01-01T10:00:00Z'
  const times = [
    { mode: 'absolute', from, to: '2026-01-01T10:15:00Z' },
    { mode: 'relative', offset_from_min: 5, offset_to_min: 10 },
    { mode: 'inherit' },
    { mode: 'live', minutes: 15 },
  ]
  const cells = times.map(time => ({
    id: time.mode, title: time.mode, cell_type: 'logs', time,
    query_config: { search: time.mode }, display_config: {},
  }))
  const searches: string[] = []
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/query/execute')) {
      searches.push(queryBody(route.request()).search)
      return route.fulfill({ contentType: 'application/json', body: queryReply(route, { rows: [] }) })
    }
    const data = {
      '/api/v1/auth/me': { user: { id: 'reader', username: 'reader', role: 'viewer' } },
      '/api/v1/tenants': { tenants: [{ id: 'default', name: 'default', enabled: true }] },
      '/api/v1/notebooks/demo': { id: 'demo', name: 'Demo', status: 'open', incident_start: from, incident_end: '', cells },
    }[path]
    return route.fulfill({ json: data ?? {} })
  })
  await page.goto('/notebooks/demo')
  const all = ['absolute', 'inherit', 'live', 'relative']
  await expect(page.getByText(/No logs match this search/)).toHaveCount(4)
  expect(searches.splice(0).sort()).toEqual(all)
  await page.clock.fastForward(61_000)
  await expect.poll(() => searches.slice().sort()).toEqual(['inherit', 'live'])
  await expect(page.getByText(/No logs match this search/)).toHaveCount(4)
  searches.length = 0
  await page.clock.fastForward(3_000)
  await page.getByTitle('Re-run every cell').click()
  await expect.poll(() => searches.slice().sort()).toEqual(all)
})
