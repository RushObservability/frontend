import { test, expect, type Page } from '@playwright/test'
import { queryBody, queryReply, queryUrl } from './query-contract'

async function stub(page: Page) {
  const searches: Record<string, any>[] = []
  const metrics: string[] = []
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async (text: string) => { (window as any).__sharedUrl = text },
    } })
  })
  await page.route('**/runtime-config.js', route => route.fulfill({ contentType: 'application/javascript', body: '' }))
  await page.route('**/api/v1/**', async route => {
    const url = queryUrl(route.request()), path = url.pathname
    let body: unknown = { services: [], views: [], keys: [], values: [], groups: [] }
    if (path === '/api/v1/auth/me') body = { user: { id: 'tester', username: 'tester', role: 'admin' } }
    if (path === '/api/v1/tenants') body = { tenants: [{ id: 'default', name: 'default', enabled: true }] }
    if (path.startsWith('/prom/')) body = { status: 'success', data: [] }
    if (path.endsWith('/query_range') || path === '/prom/api/v1/query') {
      metrics.push(url.searchParams.get('query')!)
      body = { status: 'success', data: { resultType: 'matrix', result: [] } }
    }
    if (path === '/api/v1/explore/search') {
      searches.push(queryBody(route.request()))
      body = { rows: [], count: { value: 0, kind: 'exact' }, summary: {
        histogram: [], facets: { services: [], statuses: [], methods: [] }, groups: [], interval_secs: 60,
      }, errors: {}, query_stats: {} }
    }
    await route.fulfill({ contentType: 'application/json', body: queryReply(route, body) })
  })
  return { searches, metrics }
}

test('Explore runs sensitive searches without putting them in links', async ({ page }) => {
  const state = await stub(page)
  await page.goto('/?mode=logs')
  const input = page.getByRole('textbox', { name: 'Search traces and logs' })
  await input.fill('password=fixture-value')
  await page.getByRole('button', { name: 'Run', exact: true }).click()
  await expect.poll(() => JSON.stringify(state.searches)).toContain('fixture-value')
  await expect(page).not.toHaveURL(/fixture-value/)
  await expect(page.getByTitle('Queries containing credentials cannot be shared')).toBeDisabled()
  await expect(page.getByRole('status').filter({ hasText: 'This search contains credentials' })).toContainText('cannot be shared')
  expect(await page.evaluate(() => (window as any).__sharedUrl)).toBeUndefined()

  await input.fill('service_name=gateway')
  await page.getByRole('button', { name: 'Run', exact: true }).click()
  await page.getByTitle('Copy shareable link', { exact: true }).click()
  const shared = new URL(await page.evaluate(() => (window as any).__sharedUrl))
  expect(shared.searchParams.get('q')).toBe('service_name=gateway')
})

test('Explore removes sensitive incoming filters while keeping the active search', async ({ page }) => {
  const state = await stub(page)
  const filters = [{ field: 'attributes.password', op: '=', value: 'fixture-value' }]
  await page.goto(`/?${new URLSearchParams({ mode: 'logs', filters: JSON.stringify(filters) })}`)
  await expect.poll(() => JSON.stringify(state.searches)).toContain('fixture-value')
  await expect(page).not.toHaveURL(/fixture-value/)
  await expect(page.getByTitle('Queries containing credentials cannot be shared')).toBeDisabled()
})

test('Metrics removes sensitive incoming queries and protects later executions', async ({ page }) => {
  const state = await stub(page)
  const sensitive = 'http_requests_total{api_key="fixture-value"}'
  await page.goto(`/metrics-browser?${new URLSearchParams({ q: sensitive, tab: 'graph' })}`)
  await expect.poll(() => state.metrics).toContain(sensitive)
  await expect(page).not.toHaveURL(/fixture-value/)
  await expect(page.getByTitle('Queries containing credentials cannot be shared')).toBeDisabled()
  await expect(page.getByRole('status').filter({ hasText: 'This search contains credentials' })).toContainText('cannot be shared')
  const input = page.getByRole('combobox', { name: 'Query expression' })
  await expect(input).toHaveValue(sensitive)
  await input.fill('cpu')
  await page.getByRole('button', { name: 'Execute', exact: true }).click()
  await page.getByTitle('Copy shareable link', { exact: true }).click()
  expect(new URL(await page.evaluate(() => (window as any).__sharedUrl)).searchParams.get('q')).toBe('cpu')

  await input.fill(sensitive)
  await page.getByRole('button', { name: 'Execute', exact: true }).click()
  await expect(page).not.toHaveURL(/fixture-value/)
  await expect(page.getByTitle('Queries containing credentials cannot be shared')).toBeDisabled()
})
