import { test, expect, type Page } from '@playwright/test'
import { queryUrl, queryBody, queryReply } from './query-contract'

async function stub(page: Page) {
  const requests: Array<{ filters: Array<{ value: string }>; time_range: { from: string; to: string } }> = []
  let hold = false
  let release = () => {}
  await page.route('**/api/v1/**', async route => {
    const path = queryUrl(route.request()).pathname
    let body: unknown = { deploys: [], services: [], views: [] }
    if (path === '/api/v1/auth/me') body = { user: { id: 'tester', username: 'tester', role: 'admin' } }
    if (path === '/api/v1/tenants') body = { tenants: [{ id: 'default', name: 'default', enabled: true }] }
    if (path === '/api/v1/dashboards/scope') body = {
      id: 'scope', name: 'Request scope', visibility: 'tenant',
      defaults: { time_range_minutes: 60, refresh_interval_secs: 0 },
      variables: [{ name: 'svc', type: 'static', options: ['A', 'B'], default: 'A' }],
      widgets: [{ id: 'count', title: 'Requests $svc', widget_type: 'counter',
        query_config: { source: 'spans', filters: [{ field: 'service_name', op: '=', value: '$svc' }] },
        position: { col: 1, row: 1, col_span: 6, row_span: 3 }, display_config: {},
      }],
    }
    if (path === '/api/v1/query/count') {
      const query = queryBody(route.request())
      requests.push(query)
      if (hold) { hold = false; await new Promise<void>(resolve => { release = resolve }) }
      body = [{ bucket: '2026-11-01 00:00:00', count: query.filters[0].value === 'B' ? 222 : 111 }]
    }
    try { await route.fulfill({ contentType: 'application/json', body: queryReply(route, body) }) } catch { /* superseded read */ }
  })
  return { requests, holdNext: () => { hold = true }, release: () => release() }
}

test('dashboard variables sharing a field reuse one suggestion request', async ({ page }) => {
  await stub(page)
  let suggestions = 0
  await page.route('**/api/v1/dashboards/scope', route => route.fulfill({ json: {
    id: 'scope', name: 'Shared field', visibility: 'tenant', widgets: [],
    variables: ['primary', 'secondary'].map(name => ({ name, type: 'query', field: 'service_name' })),
  } }))
  await page.route('**/api/v1/suggest/service_name', route => {
    suggestions++
    return route.fulfill({ json: ['payments', 'checkout'] })
  })
  await page.goto('/dashboards/scope')
  await expect(page.locator('select.dash-var-select option')).toHaveCount(4)
  expect(suggestions).toBe(1)
})

test('variable changes reuse unrelated counters and the dashboard window without fetching deploys', async ({ page }) => {
  await page.clock.install()
  const state = await stub(page)
  let deploys = 0
  await page.route('**/api/v1/deploys*', route => {
    deploys++
    return route.fulfill({ json: { deploys: [] } })
  })
  await page.route('**/api/v1/dashboards/scope', route => route.fulfill({ json: {
    id: 'scope', name: 'Scoped counters', visibility: 'tenant',
    variables: [{ name: 'svc', type: 'static', options: ['A', 'B'], default: 'A' }],
    widgets: ['${svc}', 'C', 'D', 'E'].map((value, i) => ({
      id: String(i), title: value + ' for $svc', widget_type: 'counter', display_config: {},
      query_config: { source: 'spans', filters: [{ field: 'service_name', op: '=', value }] },
      position: { col: 1 + 3 * i, row: 1, col_span: 3, row_span: 3 },
    })),
  } }))
  await page.goto('/dashboards/scope')
  await expect(page.getByText('111', { exact: true })).toHaveCount(4)
  await page.clock.fastForward(12_000)
  await page.locator('select.dash-var-select').selectOption('B')
  await expect(page.getByText('222', { exact: true })).toBeVisible()
  await expect(page.getByText('111', { exact: true })).toHaveCount(3)
  await expect(page.getByText('C for B', { exact: true })).toBeVisible()
  expect(state.requests).toHaveLength(5)
  expect(state.requests[4]!.time_range).toEqual(state.requests[0]!.time_range)
  expect(deploys).toBe(0)

  await page.getByRole('button', { name: 'Refresh dashboard now' }).click()
  await expect.poll(() => state.requests.length).toBe(9)
  expect(state.requests[8]!.time_range).not.toEqual(state.requests[0]!.time_range)
})

test('a variable change supersedes pending initial data and rejects a late old result', async ({ page }) => {
  const state = await stub(page)
  state.holdNext()
  await page.goto('/dashboards/scope')
  await expect.poll(() => state.requests.length).toBe(1)
  await page.locator('select.dash-var-select').selectOption('B')
  await expect(page.getByText('222', { exact: true })).toBeVisible()
  expect(state.requests.map(q => q.filters[0]!.value)).toEqual(['A', 'B'])
  state.release()
  await page.waitForTimeout(100)
  await expect(page.getByText('Requests B', { exact: true })).toBeVisible()
  await expect(page.getByText('111', { exact: true })).toHaveCount(0)
})

test('a time change is queried even while the initial widgets are pending', async ({ page }) => {
  const state = await stub(page)
  state.holdNext()
  await page.goto('/dashboards/scope')
  await expect.poll(() => state.requests.length).toBe(1)
  await page.locator('.tp-trigger').click()
  await page.getByRole('button', { name: 'Last 6h', exact: true }).click()
  await expect.poll(() => state.requests.length).toBe(2)
  const range = state.requests[1]!.time_range
  expect(Date.parse(range.to) - Date.parse(range.from)).toBe(360 * 60_000)
  state.release()
  await expect(page.getByText('111', { exact: true })).toBeVisible()
})

async function longDashboard(page: Page) {
  const state = await stub(page)
  await page.route('**/api/v1/dashboards/scope', route => route.fulfill({ json: {
    id: 'scope', name: 'Long dashboard', visibility: 'tenant',
    variables: [{ name: 'svc', type: 'static', options: ['B', 'C'], default: 'B' }],
    widgets: ['A', 'B'].map((id, i) => ({
      id, title: 'Requests ' + id, widget_type: 'counter', display_config: {},
      query_config: { source: 'spans', filters: [{ field: 'service_name', op: '=', value: i ? '$svc' : id }] },
      position: { col: 1, row: 1 + i * 30, col_span: 6, row_span: 3 },
    })),
  } }))
  await page.goto('/dashboards/scope')
  await expect(page.getByText('111', { exact: true })).toBeVisible()
  return state
}

test('a variable used offscreen waits for scrolling and uses the latest selection', async ({ page }) => {
  const state = await longDashboard(page)
  await page.locator('select.dash-var-select').selectOption('C')
  await expect(page).toHaveURL(/var-svc=C/)
  expect(state.requests).toHaveLength(1)
  await page.locator('.widget-cell').last().scrollIntoViewIfNeeded()
  await expect.poll(() => state.requests.map(q => q.filters[0]!.value)).toEqual(['A', 'C'])
  expect(state.requests[1]!.time_range).toEqual(state.requests[0]!.time_range)
})

test('offscreen panels load on scroll using the latest refresh window', async ({ page }) => {
  const state = await longDashboard(page)
  await page.locator('.tp-trigger').click()
  await page.getByRole('button', { name: 'Last 6h', exact: true }).click()
  await expect.poll(() => state.requests.length).toBe(2)
  expect(state.requests.map(q => q.filters[0]!.value)).toEqual(['A', 'A'])
  await page.locator('.widget-cell').last().scrollIntoViewIfNeeded()
  await expect(page.getByText('222', { exact: true })).toBeVisible()
  expect(state.requests.map(q => q.filters[0]!.value)).toEqual(['A', 'A', 'B'])
  expect(state.requests[2]!.time_range).toEqual(state.requests[1]!.time_range)
})

test('disabling a pending dashboard poll keeps offscreen panels available', async ({ page }) => {
  await page.clock.install()
  const state = await longDashboard(page)
  const interval = page.getByLabel('Auto-refresh interval')
  await interval.selectOption('30')
  state.holdNext()
  await page.clock.fastForward(31_000)
  await expect.poll(() => state.requests.length).toBe(2)
  await interval.selectOption('0')
  state.release()
  await page.locator('.widget-cell').last().scrollIntoViewIfNeeded()
  await expect(page.getByText('222', { exact: true })).toBeVisible()
  expect(state.requests.filter(q => q.filters[0]!.value === 'B')).toHaveLength(1)
})
