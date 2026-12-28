import { test, expect, type Page } from '@playwright/test'
import { queryUrl, queryReply } from './query-contract'

async function stub(page: Page, pattern: string, names: string[]) {
  const queries: string[] = []
  await page.route('**/api/v1/**', async route => {
    const url = queryUrl(route.request())
    const path = url.pathname
    let body: unknown = { channels: [], events: [], services: [], views: [] }
    if (path === '/api/v1/auth/me') body = { user: { id: 'tester', username: 'tester', role: 'admin' } }
    if (path === '/api/v1/tenants') body = { tenants: [{ id: 'default', name: 'default', enabled: true }] }
    if (path === '/api/v1/anomaly-rules') body = { rules: [{
      id: 'rule', name: 'Metric detector', source: 'prometheus', pattern, enabled: true,
      description: '', service_name: '', apm_metric: '', sensitivity: 3, alpha: .3,
      state: 'anomalous', last_triggered_at: new Date().toISOString(), created_at: new Date().toISOString(),
      split_labels: [], notification_channel_ids: [],
    }] }
    if (path === '/prom/api/v1/label/__name__/values') body = { status: 'success', data: names }
    if (path === '/prom/api/v1/query_range') {
      const query = url.searchParams.get('query')!
      queries.push(query)
      const end = Number(url.searchParams.get('end'))
      body = { status: 'success', data: { resultType: 'matrix', result: names.slice(0, 2).map(name => ({ metric: { __name__: name },
        values: Array.from({ length: 22 }, (_, i) => [end - (21 - i) * 15, i >= 20 ? '100' : '1']),
      })) } }
    }
    await route.fulfill({ contentType: 'application/json', body: queryReply(route, body) })
  })
  return queries
}

test('real worker matches normal saved patterns under the production CSP', async ({ page }) => {
  const queries = await stub(page, '^(cpu|memory)_.+$', ['cpu_usage', 'memory_bytes', 'requests'])
  await page.goto('/anomaly')
  await expect(page.locator('[data-chart-metric]')).toHaveCount(2)
  expect(queries).toEqual(['sum by (__name__)({__name__=~"^(cpu_usage|memory_bytes)$"})'])
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('a pathological saved regex times out while the page remains responsive', async ({ page }) => {
  await stub(page, '^(a+)+$', ['a', 'a'.repeat(30) + 'b'])
  await page.goto('/anomaly')
  // A main-thread regex would prevent even this interaction from completing.
  await page.getByRole('button', { name: /All detectors/ }).click({ timeout: 1500 })
  await expect(page.getByRole('button', { name: 'View signal', exact: false })).toBeVisible()
  await page.getByRole('button', { name: /Firing now/ }).first().click()
  await expect(page.getByRole('alert')).toHaveText('Metric pattern matching took too long. Simplify the detector pattern.', { timeout: 6000 })
  await page.getByRole('link', { name: 'Services', exact: true }).click()
  await expect(page).toHaveURL(/\/services$/)
})

test('keeps hidden charts idle and loads only expanded detectors', async ({ page }) => {
  await page.clock.install()
  const queries = await stub(page, '^cpu', ['cpu', 'cpu_idle'])
  let polls = 0
  page.on('request', r => { if (r.url().endsWith('/anomaly-rules')) polls++ })
  await page.goto('/anomaly?tab=history')
  await expect(page.getByRole('button', { name: /Firing now/ })).toContainText('1')
  await page.clock.fastForward(31_000)
  await expect.poll(() => polls).toBe(2)
  await page.getByRole('button', { name: /All detectors/ }).click()
  await expect(page.getByRole('button', { name: /View signal/ })).toBeVisible()
  expect(queries).toHaveLength(0)
  await page.getByRole('button', { name: /View signal/ }).click()
  await expect(page.locator('[data-chart-metric]')).toHaveCount(2)
  expect(queries).toHaveLength(1)
  await page.getByRole('button', { name: /Hide signal/ }).click()
  await page.clock.fastForward(31_000)
  await expect.poll(() => polls).toBe(3)
  expect(queries).toHaveLength(1)
})

test('refreshes independent APM batches and shares each service across detectors', async ({ page }) => {
  await page.clock.install()
  await stub(page, '', [])
  const services = Array.from({ length: 25 }, (_, i) => 'service-' + i)
  const rules = [...services, services[0]].map((service_name, i) => ({
    id: String(i), name: 'Detector ' + i, enabled: true, source: 'apm', state: 'anomalous',
    service_name, apm_metric: i === 25 ? 'p99' : 'p95', sensitivity: 3, alpha: .3,
    split_labels: [], notification_channel_ids: [], created_at: new Date().toISOString(),
  }))
  await page.route('**/api/v1/anomaly-rules', route => route.fulfill({ json: { rules } }))
  const batches: string[][] = []
  await page.route('**/api/v1/query/execute', async route => {
    const req = route.request().postDataJSON()
    expect(req.options.group_by).toBe('service_name')
    const names: string[] = req.filters[0].value
    expect(req.filters).toEqual([{ field: 'service_name', op: 'IN', value: names }])
    expect(names.length).toBeLessThanOrEqual(24)
    batches.push(names)
    const refresh = batches.length > 2
    const buckets = names.flatMap(group_key => Array.from({ length: 22 }, (_, i) => ({
      group_key, bucket: new Date(Date.parse(req.time_range.from) + i * 60_000).toISOString(),
      p95_ms: i >= 20 && !refresh ? 100 : 1, p99_ms: i >= 20 && refresh ? 200 : 2,
    })))
    await route.fulfill({ contentType: 'application/json', body: queryReply(route, { buckets, grouped: true }) })
  })
  await page.goto('/anomaly')
  await expect(page.locator('[data-chart-metric]')).toHaveCount(25)
  expect(batches.flat().sort()).toEqual([...services].sort())
  await page.clock.fastForward(31_000)
  await expect(page.locator('[data-chart-metric]')).toHaveCount(1)
  await expect(page.locator('[data-chart-metric]')).toHaveAttribute('data-chart-metric', 'service-0:p99')
  expect(batches).toHaveLength(4)
  expect(batches.slice(2).flat().sort()).toEqual([...services].sort())
})

test('preview groups metric names while preserving the chart order', async ({ page }) => {
  const names = ['cpu_idle', 'cpu_user']
  const queries = await stub(page, '', names)
  await page.goto('/anomaly/add')
  await page.getByPlaceholder(/Metric pattern/).fill('cpu_*')
  await expect(page.locator('.search-count')).toContainText('2 matched')
  await page.locator('.monitor-btn').click()
  await expect(page.locator('.chart-name')).toHaveText(names)
  expect(queries).toEqual(['sum by (__name__)({__name__=~"^(cpu_idle|cpu_user)$"})'])
})

async function stubEvent(page: Page, names = ['api.v2', 'checkout+blue']) {
  const now = new Date().toISOString()
  await stub(page, '', [])
  await page.route('**/api/v1/anomaly-rules/demo', route => route.fulfill({ json: {
    rule: { id: 'demo', name: 'Errors', pattern: 'requests_total', source: 'prometheus', split_labels: [],
      state: 'anomalous', enabled: true, alpha: .3, sensitivity: 3, created_at: now },
    events: [{ id: 'event', state: 'anomalous', metric: 'requests_total{status_code="502"}',
      created_at: now, message: 'High', value: 100, deviation: 2, expected: 10 }],
  } }))
  await page.route('**/api/v1/anomaly-events/event/correlations', route => route.fulfill({ json: {
    status_code: 502, window_from: now, window_to: now, services: names.map(name => ({ name, total: 5 })),
    logs: ['Timed out', 'Retrying'].map(body => ({ timestamp: '2026-10-07 12:30:00.123456000', service_name: names[0],
      trace_id: 'abc', severity_text: 'WARN', body })),
  } }))
  const queries: string[] = []
  await page.route('**/api/v1/query/execute', async route => {
    const query = queryUrl(route.request()).searchParams.get('query')
    if (!query) throw new Error('Unexpected per-service evidence query')
    queries.push(query)
    const result = [...names].reverse().map(service_name => ({ metric: { service_name },
      values: Array.from({ length: 20 }, (_, i) => [Date.now() / 1000 + i, '1']) }))
    await route.fulfill({ body: queryReply(route, { status: 'success', data: { resultType: 'matrix', result } }) })
  })
  return { names, queries }
}

test.describe('anomaly detail', () => {
  test.use({ timezoneId: 'America/Los_Angeles' })

  test('batches chart and evidence reads while preserving literal service names', async ({ page }) => {
    const { names, queries } = await stubEvent(page)
    const batches: unknown[] = []
    const ts = Date.parse('2026-10-07T12:30:00Z') * 1_000_000
    await page.route('**/api/v1/anomaly-events/event/evidence', route => {
      expect(route.request().method()).toBe('POST')
      batches.push(route.request().postDataJSON())
      return route.fulfill({ json: {
        logs: [{ Timestamp: ts + 123_456_000, ServiceName: names[0], SeverityText: 'WARN', Body: 'Timed out', TraceId: 'abc' }],
        spans: [{ timestamp: ts, service_name: names[1], trace_id: 'def', status: 'STATUS_CODE_ERROR',
          duration_ns: 12_000_000, http_method: 'GET', http_path: '/pay', http_status_code: 502,
          event_names: ['exception'], event_timestamps: [ts + 500_000_000], event_attributes: ['{"type":"Timeout"}'] }],
        meta: { partial: false },
      } })
    })
    await page.goto('/anomaly/rules/demo?event=event')
    const rows = page.locator('.corr-logs-row')
    await expect(rows.locator('.cl-body')).toContainText(['exception type=Timeout', 'Timed out', 'Retrying', 'GET /pay 502 (12ms)'])
    await expect(rows).toHaveCount(4)
    await expect(rows.first().locator('.trace-link')).toHaveAttribute('href', '/trace/def')
    expect(batches).toEqual([{ services: names }])
    const charts = page.locator('.corr-chart-card')
    await expect(charts).toHaveCount(2)
    await expect(charts.first()).toContainText(names[0]!)
    expect(queries).toHaveLength(2)
    expect(queries[1]).toBe('sum by (service_name)(rate(requests_total{status_code="502", service_name=~"^(api\\\\.v2|checkout\\\\+blue)$"}[5m]))')
  })

  test('shows partial evidence without retrying per service', async ({ page }) => {
    await stubEvent(page)
    await page.route('**/api/v1/anomaly-events/event/evidence', route => route.fulfill({ json: {
      logs: [{ Timestamp: Date.now() * 1_000_000, ServiceName: 'api.v2', Body: 'Still available', SeverityText: 'INFO', TraceId: '' }],
      spans: null, meta: { partial: true },
    } }))
    await page.goto('/anomaly/rules/demo?event=event')
    const panel = page.locator('.corr-logs-section')
    await expect(panel).toContainText('Could not load spans.')
    await expect(panel).toContainText('Still available')
    await expect(panel).toContainText('Retrying')
  })

  test('keeps invalid service names from breaking the entire batch', async ({ page }) => {
    await stubEvent(page, ['api.v2', ' ', 'é'.repeat(513)])
    await page.route('**/api/v1/anomaly-events/event/evidence', route => {
      expect(route.request().postDataJSON()).toEqual({ services: ['api.v2'] })
      return route.fulfill({ json: { logs: [], spans: [], meta: { partial: false } } })
    })
    await page.goto('/anomaly/rules/demo?event=event')
    await expect(page.locator('.corr-logs-section')).toContainText('Some service names were blank or too long to query.')
  })

  test('keeps correlation logs when the batch fails', async ({ page }) => {
    await stubEvent(page)
    await page.route('**/api/v1/anomaly-events/event/evidence', route => route.fulfill({ status: 503 }))
    await page.goto('/anomaly/rules/demo?event=event')
    const panel = page.locator('.corr-logs-section')
    await expect(panel).toContainText('Could not load service logs and spans.')
    await expect(panel.locator('.corr-logs-row')).toHaveCount(2)
  })
})
