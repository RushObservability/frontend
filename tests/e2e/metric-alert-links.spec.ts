import { test, expect, type Page } from '@playwright/test'
import { queryUrl, queryReply } from './query-contract'

const metric = {
  __name__: 'rush_audit_outbox_events',
  instance: 'unknown',
  service_name: 'wide-self-metrics',
}
const selector = 'rush_audit_outbox_events{instance="unknown", service_name="wide-self-metrics"}'

async function stubMetricAlertApi(page: Page, series: Record<string, string> = metric) {
  const state = { previews: [] as Record<string, any>[], saves: [] as Record<string, any>[] }
  await page.route('**/api/v1/**', async route => {
    const path = queryUrl(route.request()).pathname
    let body: unknown = { channels: [], monitors: [], services: [], views: [], suggestions: [], values: [] }
    if (path === '/api/v1/auth/me') body = { user: { id: 'test-user', username: 'tester', role: 'admin' } }
    if (path === '/api/v1/tenants') body = { tenants: [{ id: 'default', name: 'default', enabled: true }] }
    if (path === '/api/v1/monitors/preview') {
      state.previews.push(route.request().postDataJSON())
      body = { current_value: null, timeseries: [], series: [], simulated_events: [] }
    }
    if (path === '/api/v1/monitors' && route.request().method() === 'POST') {
      state.saves.push(route.request().postDataJSON())
      body = { id: 'test-alert' }
    }
    if (path.startsWith('/prom/api/v1/')) {
      body = { status: 'success', data: [] }
      if (path.endsWith('/query_range')) {
        const now = Math.floor(Date.now() / 1000)
        body = { status: 'success', data: { resultType: 'matrix', result: [{ metric: series, values: [[now - 60, '1'], [now, '2']] }] } }
      }
    }
    await route.fulfill({ contentType: 'application/json', body: queryReply(route, body) })
  })
  return state
}

async function openMetricQuery(page: Page, expression: string) {
  await page.goto('/metrics-browser')
  await page.getByPlaceholder('Enter a PromQL expression...', { exact: true }).fill(expression)
  await page.getByRole('button', { name: 'Execute', exact: true }).click()
}

test('metric browser deep links survive a full reload and shared links use the UI route', async ({ page }) => {
  await stubMetricAlertApi(page)
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async (text: string) => { (window as any).__sharedUrl = text },
    } })
  })
  const expression = 'sum(rate(http_requests_total{service_name="payments"}[5m]))'
  const params = new URLSearchParams({ q: expression, t: '180', tab: 'table' })
  const response = await page.goto(`/metrics-browser?${params}`)
  expect(response?.headers()['content-type']).toContain('text/html')
  const editor = page.getByRole('combobox', { name: 'Query expression' })
  await expect(editor).toHaveValue(expression)
  await expect(page.getByRole('link', { name: 'Metrics', exact: true })).toHaveAttribute('href', '/metrics-browser')
  const reload = await page.reload()
  expect(reload?.headers()['content-type']).toContain('text/html')
  await expect(editor).toHaveValue(expression)
  expect(new URL(page.url()).pathname).toBe('/metrics-browser')
  expect(new URL(page.url()).searchParams.get('t')).toBe('180')
  expect(new URL(page.url()).searchParams.get('tab')).toBe('table')
  await page.getByTitle('Copy shareable link', { exact: true }).click()
  await expect.poll(() => page.evaluate(() => (window as any).__sharedUrl)).toBeTruthy()
  const shared = new URL(await page.evaluate(() => (window as any).__sharedUrl))
  expect(shared.pathname).toBe('/metrics-browser')
  expect(shared.searchParams.get('q')).toBe(expression)
  expect(shared.searchParams.get('t')).toBe('180')
  expect(shared.searchParams.get('tab')).toBe('table')
})

test('Alert from series opens the metric alert form with the exact series selector', async ({ page }, testInfo) => {
  const state = await stubMetricAlertApi(page)
  await openMetricQuery(page, 'rush_audit_outbox_events')
  await page.locator('.metric-series-action').click()
  await expect(page).toHaveURL(/\/alerts\/new\?/)
  await expect(page.getByRole('heading', { name: 'New alert', exact: true })).toBeVisible()
  await expect(page.locator('.mf-expr-container input')).toHaveValue(selector)
  await expect(page.getByRole('button', { name: 'Visual builder', exact: true })).toBeVisible()
  expect(new URL(page.url()).searchParams.get('promql')).toBe(selector)
  await expect.poll(() => state.previews.at(-1)?.query_config?.expression).toBe(selector)
  expect(state.saves).toHaveLength(0)
  await page.reload()
  await expect(page.locator('.mf-expr-container input')).toHaveValue(selector)
  await page.screenshot({ path: testInfo.outputPath('metric-alert-form.png'), fullPage: true, animations: 'disabled' })
  await page.getByPlaceholder('High latency on checkout service', { exact: true }).fill('Audit outbox backlog')
  await page.locator('#monitor-alert-threshold').fill('10')
  await page.getByRole('button', { name: 'Save alert', exact: true }).click()
  await expect.poll(() => state.saves.length).toBe(1)
  expect(state.saves[0]).toMatchObject({ type: 'metric', query_config: { expression: selector }, critical: 10 })
})

test('old metric alert bookmarks redirect without losing the PromQL', async ({ page }) => {
  await stubMetricAlertApi(page)
  await page.goto(`/alerts/rules/add?${new URLSearchParams({ promql: selector, signal: 'metrics' })}`)
  await expect(page).toHaveURL(/\/alerts\/new\?/)
  await expect(page.locator('.mf-expr-container input')).toHaveValue(selector)
})

test('the query alert action preserves expressions containing operators and quoted labels', async ({ page }) => {
  await stubMetricAlertApi(page)
  const expression = 'sum(rate(http_requests_total{service_name="a&b", route=~"/api/.+"}[5m])) > 0'
  await openMetricQuery(page, expression)
  await page.getByTitle('Create alert from this query', { exact: true }).click()
  await expect(page.locator('.mf-expr-container input')).toHaveValue(expression)
})

test('series selectors escape label values and retain counter rate defaults', async ({ page }) => {
  const service = 'a"b\\c\nnext'
  await stubMetricAlertApi(page, { ...metric, __name__: 'requests_total', service_name: service })
  await openMetricQuery(page, 'requests_total')
  await page.locator('.metric-series-action').click()
  await expect(page.locator('.mf-expr-container input')).toHaveValue(`rate(requests_total{instance="unknown", service_name=${JSON.stringify(service)}}[5m])`)
})

test('a new alert without a metric link still opens the empty visual builder', async ({ page }) => {
  await stubMetricAlertApi(page)
  await page.goto('/alerts/new')
  await expect(page.getByRole('heading', { name: 'New alert', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Edit expression', exact: true })).toBeVisible()
  await expect(page.locator('.mf-expr-readonly')).toHaveText('Configure below...')
})

for (const expression of [
  'sum by (service_name) (rate(http_requests_total[5m]))',
  'rate(http_requests_total{service_name="articles"}[1m])',
  'histogram_quantile(0.95, sum by (le) (rate(request_duration_bucket[5m])))',
  'http_requests_total{service_name="articles"} > 10',
]) {
  test(`series alerts preserve the executed expression: ${expression}`, async ({ page }) => {
    const state = await stubMetricAlertApi(page, expression.includes(' > ')
      ? { __name__: 'http_requests_total', service_name: 'articles' }
      : { service_name: 'articles' })
    await openMetricQuery(page, expression)
    await expect(page.locator('.metric-series-action')).toBeVisible()
    await expect(page.getByText('Uses the full query, including all returned series.')).toBeVisible()
    // Unexecuted editor changes must not alter the meaning of existing results.
    await page.getByRole('combobox', { name: 'Query expression' }).fill('up')
    await page.locator('.metric-series-action').click()
    await expect(page.locator('.mf-expr-container input')).toHaveValue(expression)
    await expect.poll(() => state.previews.at(-1)?.query_config?.expression).toBe(expression)
    expect(state.saves).toHaveLength(0)
  })
}

test('only composite alerts load the monitor list, once', async ({ page }) => {
  await stubMetricAlertApi(page)
  let reads = 0
  page.on('request', r => { if (r.url().endsWith('/api/v1/monitors')) reads++ })
  await page.goto('/alerts/new')
  const composite = page.getByRole('button', { name: 'Composite', exact: true })
  await expect(composite).toBeVisible()
  expect(reads).toBe(0)
  await composite.click()
  await expect(page.getByText('No existing alerts')).toBeVisible()
  await page.getByRole('button', { name: 'Metric', exact: true }).click()
  await composite.click()
  await expect(page.getByText('No existing alerts')).toBeVisible()
  expect(reads).toBe(1)
})
