import { expect, test, type Page } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.route('**/api/v1/**', route => {
    const data = {
      '/api/v1/auth/me': { user: { id: 'reader', username: 'reader', role: 'viewer' } },
      '/api/v1/tenants': { tenants: [{ id: 'default', name: 'default', enabled: true }] },
      '/api/v1/rum/apps': { apps: [{ AppName: 'shop', cnt: 1200 }, { AppName: 'cart', cnt: 18 }] },
    }[new URL(route.request().url()).pathname]
    return route.fulfill({ json: data ?? {} })
  })
})

test('loads one batch for the saved window and keeps apps without vitals in list order', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('rush:v2:reader:user:time-range-minutes', '180'))
  const apps = Array.from({ length: 25 }, (_, i) => ({ AppName: 'app-' + i, cnt: 100 - i }))
  const vitals = [
    { AppName: 'app-24', VitalName: 'LCP', p75: 3200 },
    { AppName: 'app-0', VitalName: 'CLS', p75: 0.075 },
    { AppName: 'app-24', VitalName: 'INP', p75: 140 },
  ]
  const requests: string[] = []
  await page.route('**/api/v1/rum/apps', route => {
    requests.push('apps')
    return route.fulfill({ json: { apps } })
  })
  await page.route('**/api/v1/rum/vitals', route => {
    requests.push('vitals')
    const req = route.request()
    expect(req.method()).toBe('POST')
    const body = req.postDataJSON()
    expect(body).toEqual({ group_by: 'app_name', filters: [], time_range: { from: expect.any(String), to: expect.any(String) } })
    expect(Date.parse(body.time_range.to) - Date.parse(body.time_range.from)).toBe(180 * 60_000)
    return route.fulfill({ json: { vitals, percentile: 75 } })
  })

  await page.goto('/rum')
  const rows = page.locator('.sv-row')
  await expect(rows.locator('.sv-name-primary')).toHaveText(apps.map(app => app.AppName))
  await expect(rows.first().locator('.sv-vital-value')).toHaveText('0.075')
  await expect(rows.nth(1).locator('.sv-events-value')).toHaveText('99')
  await expect(rows.nth(1).locator('.sv-vital-empty')).toHaveCount(5)
  await expect(rows.last().locator('.sv-vital-value')).toHaveText(['3.20s', '140ms'])
  expect(requests).toEqual(['apps', 'vitals'])
})

test('skips vitals for an empty app list', async ({ page }) => {
  await page.route('**/api/v1/rum/apps', route => route.fulfill({ json: { apps: [] } }))
  const requests: string[] = []
  page.on('request', req => { if (req.url().endsWith('/rum/vitals')) requests.push(req.url()) })
  await page.goto('/rum')
  await expect(page.getByText('No RUM data yet')).toBeVisible()
  expect(requests).toHaveLength(0)
})

test('falls back to filtered reads only on the legacy grouping rejection', async ({ page }) => {
  const requested: string[] = []
  await page.route('**/api/v1/rum/vitals', route => {
    const body = route.request().postDataJSON()
    if (body.group_by) return route.fulfill({ status: 400, contentType: 'text/plain', body: 'group_by must be page_path' })
    requested.push(body.filters[0].value)
    if (body.filters[0].value === 'cart') return route.fulfill({ status: 503 })
    return route.fulfill({ json: { vitals: [{ VitalName: 'LCP', p75: 120 }] } })
  })
  await page.goto('/rum')
  await expect(page.locator('.sv-vital-value')).toHaveText('120ms')
  await expect(page.locator('.sv-row').last().locator('.sv-vital-empty')).toHaveCount(5)
  expect(requested.sort()).toEqual(['cart', 'shop'])
})

test('keeps event counts without retrying a rejected time range per app', async ({ page }) => {
  let requests = 0
  await page.route('**/api/v1/rum/vitals', route => {
    requests++
    return route.fulfill({ status: 400, json: { error: { code: 'time_range_too_large', message: 'Shorten the time range.' } } })
  })
  await page.goto('/rum')
  await expect(page.locator('.sv-events-value')).toHaveText(['1.2k', '18'])
  await expect(page.locator('.sv-vital-empty')).toHaveCount(10)
  expect(requests).toBe(1)
})

function analyticsCalls(page: Page) {
  const calls: string[] = []
  page.on('request', req => {
    const path = new URL(req.url()).pathname
    if (path.startsWith('/api/v1/rum/') && req.method() === 'POST') calls.push(path.slice('/api/v1/rum/'.length))
  })
  return calls
}

const appOverview = {
  summary: { sessions: 29, users: 15, page_views: 44, avg_load_ms: 480, bounce_rate: 0.25, error_sessions: 2, error_rate: 2 / 29 },
  vitals: [{ VitalName: 'INP', p75: 120, good_pct: 90, needs_improvement_pct: 10, poor_pct: 0 }],
  pages: [{ PagePath: '/checkout', views: 33, unique_sessions: 20, avg_load_ms: 300, error_count: 1 }],
  sessions: [{ SessionId: 'visit-123', UserId: 'reader-1', browser: 'Chrome', page_count: 3, error_count: 1, duration_s: 15 }],
  errors: [{ fingerprint: 'fp-1', message: 'Payment failed', error_type: 'TypeError', count: 2, sessions: 1 }],
  meta: { partial: false },
}

test('app overview reads all five panels once per window and clears failed panels', async ({ page }) => {
  const calls = analyticsCalls(page)
  const minutes: number[] = []
  await page.route('**/api/v1/rum/overview', route => {
    const body = route.request().postDataJSON()
    expect(body).toEqual({ app_name: 'shop', time_range: { from: expect.any(String), to: expect.any(String) } })
    minutes.push((Date.parse(body.time_range.to) - Date.parse(body.time_range.from)) / 60_000)
    return route.fulfill({ json: minutes.length === 1 ? appOverview : {
      ...appOverview, vitals: null, errors: null, sessions: [], meta: { partial: true },
    } })
  })
  await page.goto('/rum/shop?t=180')
  await expect(page.getByRole('link', { name: 'Overview', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('definition')).toHaveText(['29', '15', '44', '480ms', '25%', /6.9%.*2 of 29/])
  const vitals = page.getByRole('region', { name: 'Web Vitals' })
  await expect(vitals.getByText('120ms')).toBeVisible()
  await expect(vitals.getByText('Interaction to Next Paint')).toBeVisible()
  await vitals.getByRole('button', { name: 'Show thresholds' }).click()
  await expect(vitals.getByText('Good ≤ 200ms · Poor > 500ms')).toBeVisible()
  await expect(page.getByRole('link', { name: '6.9%' })).toHaveAttribute('href', '/rum/shop/sessions?t=180&has_error=1')
  await expect(page.getByText('/checkout', { exact: true })).toBeVisible()
  await expect(page.getByText('reader-1')).toBeVisible()
  await expect(page.getByRole('link', { name: /visit-12/ })).toHaveAttribute('href', '/rum/shop/sessions/visit-123')
  await expect(page.getByRole('link', { name: 'Payment failed' })).toHaveAttribute('href', '/rum/shop/errors/fp-1')
  expect(calls).toEqual(['overview'])

  await page.locator('.tp-trigger').click()
  await page.getByRole('button', { name: 'Last 5m', exact: true }).click()
  await expect(page).toHaveURL(/\/rum\/shop\?t=5$/)
  await expect(page.getByText('Could not load web vitals')).toBeVisible()
  await expect(page.getByText('Could not load errors')).toBeVisible()
  await expect(page.getByText('No sessions in this period.')).toBeVisible()
  await expect(page.getByText('Payment failed')).toHaveCount(0)
  await expect(page.getByText('/checkout', { exact: true })).toBeVisible()
  await expect(vitals.getByText('120ms')).toHaveCount(0)
  expect(calls).toEqual(['overview', 'overview'])
  expect(minutes).toEqual([180, 5])
})

test('page exploration stays scoped to the app, path and lookback without session IDs', async ({ page }) => {
  const calls = analyticsCalls(page)
  const paths = ['/home', '/billing', '/checkout', '/pricing', '/about', '/orders/42?view=all&v=1']
  await page.route('**/api/v1/rum/overview', route => route.fulfill({ json: {
    ...appOverview,
    summary: { sessions: 0, avg_load_ms: 0 },
    pages: paths.map(PagePath => ({ ...appOverview.pages[0], PagePath, avg_load_ms: 0 })),
    sessions: [], errors: [],
  } }))
  await page.route('**/api/v1/rum/query', route => route.fulfill({ json: { rows: [] } }))
  await page.goto('/rum/shop?t=180')
  const pages = page.getByRole('region', { name: 'Top pages' })
  await expect(page.getByText(/no session ID/i)).toBeVisible()
  await expect(pages.getByRole('columnheader', { name: 'Sessions' })).toHaveCount(0)
  await expect(pages.getByText('0ms', { exact: true })).toHaveCount(0)
  await pages.getByRole('button', { name: 'Next pages' }).click()
  await expect(pages.getByRole('button', { name: 'Next pages' })).toBeDisabled()
  expect(calls).toEqual(['overview'])
  const query = page.waitForRequest(request => request.url().endsWith('/rum/query'))
  await pages.getByRole('link', { name: paths[5]! }).click()
  const body = (await query).postDataJSON()
  expect(body.filters).toEqual([{ field: 'AppName', op: '=', value: 'shop' }, { field: 'page_path', op: '=', value: paths[5] }])
  expect(Date.parse(body.time_range.to) - Date.parse(body.time_range.from)).toBe(180 * 60_000)
})

test('refresh retries the selected window and the overview fits a narrow screen', async ({ page }) => {
  const ends: string[] = []
  await page.setViewportSize({ width: 375, height: 812 })
  await page.route('**/api/v1/rum/overview', route => {
    ends.push(route.request().postDataJSON().time_range.to)
    return ends.length === 1 ? route.fulfill({ status: 503 }) : route.fulfill({ json: appOverview })
  })
  await page.goto('/rum/shop?t=5')
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(page.getByText('reader-1')).toBeVisible()
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect.poll(() => ends.length).toBe(3)
  expect(Date.parse(ends[2]!)).toBeGreaterThan(Date.parse(ends[0]!))
  await expect(page.getByRole('link', { name: 'All sessions' })).toHaveAttribute('href', '/rum/shop/sessions?t=5')
  expect(await page.locator('main, .data-table-wrap').evaluateAll(nodes => nodes.every(el => el.scrollWidth <= el.clientWidth + 1))).toBe(true)
})

test('changing the app window cancels the old batch before it can trigger a fallback', async ({ page }) => {
  const calls = analyticsCalls(page)
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/v1/rum/overview', async route => {
    if (calls.length === 1) {
      await pending
      return route.fulfill({ status: 404 })
    }
    return route.fulfill({ json: appOverview })
  })
  const aborted = page.waitForEvent('requestfailed', req => req.url().endsWith('/rum/overview'))
  await page.goto('/rum/shop')
  await expect.poll(() => calls).toEqual(['overview'])
  await page.locator('.tp-trigger').click()
  await page.getByRole('button', { name: 'Last 5m', exact: true }).click()
  await expect(page.getByText('reader-1')).toBeVisible()
  release()
  await aborted
  await expect(page.getByText('reader-1')).toBeVisible()
  expect(calls).toEqual(['overview', 'overview'])
})

test('an app overview outage does not fan out into five retries', async ({ page }) => {
  const calls = analyticsCalls(page)
  await page.route('**/api/v1/rum/overview', route => route.fulfill({ status: 503 }))
  await page.goto('/rum/shop')
  await expect(page.getByText('Could not load the app overview')).toBeVisible()
  expect(calls).toEqual(['overview'])
})

test('older servers use scoped overview reads and only probe the missing route once', async ({ page }) => {
  const calls = analyticsCalls(page)
  const legacy = ['errors', 'pages', 'sessions', 'summary', 'vitals'] as const
  await page.route('**/api/v1/rum/overview', route => route.fulfill({ status: 404 }))
  for (const key of legacy) {
    await page.route('**/api/v1/rum/' + key, route => {
      const body = route.request().postDataJSON()
      expect(body.filters).toEqual([{ field: 'AppName', op: '=', value: 'shop' }])
      if (key !== 'pages' && key !== 'vitals') expect(body.app_name).toBe('shop')
      if (key === 'pages' || key === 'sessions') expect(body.limit).toBe(20)
      if (key === 'errors') {
        expect(body.limit).toBe(10)
        return route.fulfill({ status: 503 })
      }
      if (key === 'summary') return route.fulfill({ json: {} })
      return route.fulfill({ json: { [key]: appOverview[key] } })
    })
  }
  await page.goto('/rum/shop')
  await expect(page.getByText('reader-1')).toBeVisible()
  await expect(page.getByText('Could not load errors')).toBeVisible()
  await expect(page.getByText('Could not load the summary')).toBeVisible()
  expect(calls[0]).toBe('overview')
  expect(calls.slice(1).sort()).toEqual(legacy)
  await page.locator('.tp-trigger').click()
  await page.getByRole('button', { name: 'Last 5m', exact: true }).click()
  await expect.poll(() => calls.slice(6).sort()).toEqual(legacy)
})

test('legacy session links skip app overview reads', async ({ page }) => {
  const calls = analyticsCalls(page)
  await page.goto('/rum/shop?session=visit-123')
  await expect(page).toHaveURL(/\/rum\/shop\/sessions\/visit-123$/)
  expect(calls).toEqual([])
})

const totals = { visitors: 23, sessions: 29, page_views: 44, bounce_rate: 0.25, avg_session_duration_ms: 100 }
const overview = { current: totals, previous: totals }
const breakdown = (value: string) => ({ ...totals, value })
const vital = (PagePath: string) => ({ PagePath, VitalName: 'LCP', value: 123 })

test('analytics batches the selected panels and only refreshes the control that changed', async ({ page }) => {
  const calls = analyticsCalls(page)
  const batches: Record<string, unknown>[] = []
  await page.route('**/api/v1/rum/analytics/batch', route => {
    const body = route.request().postDataJSON()
    batches.push(body)
    const breakdowns = Object.fromEntries(body.dimensions.map((d: string) => [d, [breakdown(d)]]))
    return route.fulfill({ json: { overview, breakdowns, vitals: [vital('/shop')], percentile: body.percentile, meta: { partial: false } } })
  })
  await page.route('**/api/v1/rum/analytics/breakdown', route => {
    expect(route.request().postDataJSON()).toMatchObject({ dimension: 'os', limit: 10 })
    return route.fulfill({ json: { rows: [breakdown('iOS')] } })
  })
  await page.route('**/api/v1/rum/vitals', route => {
    expect(route.request().postDataJSON()).toMatchObject({ group_by: 'page_path', percentile: 90 })
    return route.fulfill({ json: { vitals: [vital('/shop')] } })
  })
  await page.goto('/rum/shop/analytics')
  await expect(page.locator('.rum-tile-value').first()).toHaveText('23')
  await expect.poll(() => calls).toEqual(['analytics/batch', 'page-backend'])
  expect(batches[0]).toMatchObject({
    app_name: 'shop', dimensions: ['path', 'referrer_domain', 'browser', 'country'],
    percentile: 75, breakdown_limit: 10, time_range: { from: expect.any(String), to: expect.any(String) },
  })
  await page.getByRole('button', { name: 'OS', exact: true }).click()
  await expect(page.getByTitle('Filter by iOS')).toBeVisible()
  await page.getByRole('button', { name: 'p90' }).click()
  await expect.poll(() => calls.slice(2)).toEqual(['analytics/breakdown', 'vitals'])
  await page.getByTitle('Filter by iOS').click()
  await expect(page.getByTitle('Filter by os', { exact: true })).toBeVisible()
  expect(batches[1]).toMatchObject({
    dimensions: ['path', 'referrer_domain', 'os', 'country'], percentile: 90,
    filters: expect.arrayContaining([{ field: 'OsName', op: '=', value: 'iOS' }]),
  })
  expect(calls.slice(4)).toEqual(['analytics/batch'])
})

test('a late partial batch keeps newer breakdowns and vitals without retrying failed panels', async ({ page }) => {
  const calls = analyticsCalls(page)
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/v1/rum/analytics/batch', async route => {
    await pending
    return route.fulfill({ json: {
      overview, breakdowns: null, vitals: [vital('/stale')], percentile: 75, meta: { partial: true },
    } })
  })
  await page.route('**/api/v1/rum/analytics/breakdown', route => route.fulfill({ json: { rows: [breakdown('Linux')] } }))
  await page.route('**/api/v1/rum/vitals', route => route.fulfill({ json: { vitals: [vital('/new')] } }))
  await page.goto('/rum/shop/analytics')
  await expect.poll(() => calls).toEqual(['analytics/batch'])
  await page.getByRole('button', { name: 'OS', exact: true }).click()
  await expect(page.getByTitle('Filter by Linux')).toBeVisible()
  await page.getByRole('button', { name: 'p99' }).click()
  await expect.poll(() => calls.at(-1)).toBe('page-backend')
  release()
  await expect(page.locator('.rum-tile-value').first()).toHaveText('23')
  await expect(page.getByText('Could not load this breakdown')).toHaveCount(3)
  await expect(page.getByTitle('Filter by Linux')).toBeVisible()
  await expect(page.getByRole('button', { name: '/new', exact: true })).toBeVisible()
  expect(calls).toEqual(['analytics/batch', 'analytics/breakdown', 'vitals', 'page-backend'])
})

test('a partial refresh keeps successful tables and clears stale page endpoints', async ({ page }) => {
  const calls = analyticsCalls(page)
  await page.route('**/api/v1/rum/analytics/batch', route => {
    const partial = route.request().postDataJSON().filters.some((f: { field: string }) => f.field === 'PagePath')
    return route.fulfill({ json: {
      overview: partial ? null : overview,
      breakdowns: { path: [breakdown('/cart')], referrer_domain: [], browser: [], country: [] },
      vitals: partial ? null : [vital('/shop')], percentile: 75, meta: { partial },
    } })
  })
  await page.goto('/rum/shop/analytics')
  await expect.poll(() => calls).toEqual(['analytics/batch', 'page-backend'])
  await page.getByTitle('Filter by /cart').click()
  await expect(page.getByText('Could not load page vitals')).toBeVisible()
  await expect(page.getByText('Could not load the traffic overview.')).toBeVisible()
  await expect(page.getByTitle('Filter by /cart')).toBeVisible()
  await expect(page.getByText('No data for this breakdown')).toHaveCount(3)
  await expect(page.getByText('Select a page.', { exact: true })).toBeVisible()
  expect(calls).toEqual(['analytics/batch', 'page-backend', 'analytics/batch'])
})

test('a failed batch reports errors without retrying six reads', async ({ page }) => {
  const calls = analyticsCalls(page)
  await page.route('**/api/v1/rum/analytics/batch', route => route.fulfill({ status: 503 }))
  await page.goto('/rum/shop/analytics')
  await expect(page.getByText('Could not load the traffic overview.')).toBeVisible()
  await expect(page.getByText('Could not load this breakdown')).toHaveCount(4)
  await expect(page.getByText('Could not load page vitals')).toBeVisible()
  expect(calls).toEqual(['analytics/batch'])
})

test('older servers fall back once and wait for the new window before requesting page endpoints', async ({ page }) => {
  const calls = analyticsCalls(page)
  await page.route('**/api/v1/rum/analytics/batch', route => route.fulfill({ status: 404 }))
  await page.route('**/api/v1/rum/analytics/overview', route => route.fulfill({ json: overview }))
  await page.route('**/api/v1/rum/analytics/breakdown', route => route.fulfill({ json: { rows: [] } }))
  const pages: string[] = []
  let vitalsRequests = 0
  await page.route('**/api/v1/rum/vitals', route => route.fulfill({
    json: { vitals: [{ PagePath: ++vitalsRequests === 1 ? '/old' : '/new', VitalName: 'LCP', p75: 123 }] },
  }))
  await page.route('**/api/v1/rum/page-backend', route => {
    pages.push(route.request().postDataJSON().page_path)
    return route.fulfill({ json: { endpoints: [] } })
  })
  await page.goto('/rum/shop/analytics')
  await expect.poll(() => pages).toEqual(['/old'])
  await page.locator('.tp-trigger').click()
  await page.locator('.tp-preset').filter({ hasText: '3h' }).first().click()
  await expect.poll(() => pages).toEqual(['/old', '/new'])
  expect(calls.filter(c => c === 'analytics/batch')).toHaveLength(1)
  expect(calls.filter(c => c === 'analytics/overview')).toHaveLength(2)
  expect(calls.filter(c => c === 'analytics/breakdown')).toHaveLength(8)
})
