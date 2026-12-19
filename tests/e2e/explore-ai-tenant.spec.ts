import { test, expect, type Page } from '@playwright/test'
import { queryBody, queryReply, queryUrl } from './query-contract'

async function stub(page: Page, parseStatus = 200) {
  const parses: { tenant: string | undefined; body: unknown }[] = []
  const searches: Record<string, any>[] = []
  await page.addInitScript(() => localStorage.setItem('rush:v2:tester:user:active-tenant', 'customer-a'))
  await page.route('**/runtime-config.js', route => route.fulfill({ contentType: 'application/javascript', body: '' }))
  await page.route('**/api/v1/**', async route => {
    const request = route.request(), path = queryUrl(request).pathname
    let body: unknown = { services: [], views: [], keys: [], values: [], groups: [] }
    if (path === '/api/v1/auth/me') body = { user: { id: 'tester', username: 'tester', role: 'admin', tenant_id: 'default' } }
    if (path === '/api/v1/tenants') body = { tenants: ['default', 'customer-a'].map(name => ({ id: name, name, enabled: true })) }
    if (path === '/api/v1/parse-query') {
      parses.push({ tenant: request.headers()['x-rush-tenant'], body: request.postDataJSON() })
      await route.fulfill({ status: parseStatus, contentType: 'application/json', body: JSON.stringify(
        parseStatus === 200 ? { filters: [], search: 'parsed checkout request', confidence: 0.95 } : { error: 'Forbidden' },
      ) })
      return
    }
    if (path === '/api/v1/explore/search') {
      searches.push(queryBody(request))
      body = { rows: [], count: { value: 0, kind: 'exact' }, summary: {
        histogram: [], facets: { services: [], statuses: [], methods: [] }, groups: [], interval_secs: 60,
      }, errors: {}, query_stats: {} }
    }
    await route.fulfill({ contentType: 'application/json', body: queryReply(route, body) })
  })
  return { parses, searches }
}

for (const [mode, schema] of [['logs', 'logs'], ['traces', 'spans']] as const) {
  test(`AI parsing in ${mode} uses the selected tenant`, async ({ page }) => {
    const state = await stub(page)
    await page.goto(`/?mode=${mode}`)
    await expect(page.getByRole('button', { name: 'customer-a', exact: true })).toContainText('customer-a')
    await page.getByTitle('Natural language search (✦)', { exact: true }).click()
    await page.getByRole('textbox', { name: 'Natural language search', exact: true }).fill('mysterious checkout behavior')
    await page.getByTitle('Let AI parse this query', { exact: true }).click()
    await expect.poll(() => state.parses).toEqual([{ tenant: 'customer-a', body: { query: 'mysterious checkout behavior', mode: schema } }])
    await expect(page.getByTitle('Let AI parse this query', { exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: 'Apply', exact: true }).click()
    await expect.poll(() => JSON.stringify(state.searches)).toContain('parsed checkout request')
  })
}

test('a rejected AI request keeps the local parse available', async ({ page }) => {
  const state = await stub(page, 403)
  await page.goto('/?mode=logs')
  await page.getByTitle('Natural language search (✦)', { exact: true }).click()
  await page.getByRole('textbox', { name: 'Natural language search', exact: true }).fill('mysterious checkout behavior')
  await page.getByTitle('Let AI parse this query', { exact: true }).click()
  await expect.poll(() => state.parses.length).toBe(1)
  await expect(page.getByTitle('Let AI parse this query', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Apply', exact: true }).click()
  await expect.poll(() => JSON.stringify(state.searches)).toContain('mysterious checkout behavior')
})
