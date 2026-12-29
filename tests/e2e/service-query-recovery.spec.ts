import { test, expect, type Page } from '@playwright/test'
import { queryUrl, queryBody, queryReply } from './query-contract'
import { serviceDetail } from './service-detail'
import type { ServiceGraph } from '../../src/types'

async function stub(page: Page, chartBuckets = 1) {
  const state = { ...serviceDetail(), graph: undefined as ServiceGraph | undefined, failSeries: false, failGraph: false, intervals: [] as string[], reads: [] as URL[] }
  await page.route('**/api/v1/**', async route => {
    const url = queryUrl(route.request())
    const path = url.pathname
    state.reads.push(url)
    let body: unknown = { services: [], nodes: [], edges: [], deploys: [], monitors: [], slos: [], rules: [], endpoints: [], groups: [], funnels: [], views: [], values: [], suggestions: ['payments'] }
    if (path === '/api/v1/auth/me') body = { user: { id: 'service-reader', username: 'reader', role: 'admin' } }
    if (path === '/api/v1/tenants') body = { tenants: [{ id: 'default', name: 'default', enabled: true }] }
    if (path === '/api/v1/suggest/service_name') body = ['payments']
    if (path === '/api/v1/query') body = { rows: [], total: 0 }
    if (path === '/api/v1/services/graph') {
      if (state.failGraph) { await route.fulfill({ status: 503, body: 'unavailable' }); return }
      body = state.graph ?? { nodes: [{ service_name: 'payments', request_count: 120, error_count: 6 }], edges: [] }
    }
    if (path === '/api/v1/query/timeseries') {
      const request = queryBody(route.request())
      state.intervals.push(request.interval)
      // Mirror the server whitelist, rather than accepting every client token.
      if (state.failSeries || !['1s', '10s', '1m', '5m', '15m', '1h', '1d'].includes(request.interval)) {
        await route.fulfill({ status: state.failSeries ? 503 : 400, body: 'unavailable' }); return
      }
      const buckets = Array.from({ length: chartBuckets }, (_, index) => {
        const spike = index === 11 || index === 35
        return {
          bucket: new Date(new Date(request.time_range.from).getTime() + index * 60_000).toISOString(),
          count: 120 + index % 7 * 10,
          error_count: spike ? 26 : 6 + index % 3,
          avg_duration_ms: spike ? 240 : 50,
          p50_ms: 40 + index % 11,
          p95_ms: spike ? 500 : 80 + index % 13,
          p99_ms: spike ? 585 : 100 + index % 17,
        }
      }).filter((_, index) => index < 17 || index > 19)
      body = { buckets }
    }
    if (path === '/api/v1/services/signals') body = state.signals
    if (path === '/api/v1/services/overview') body = state.overview
    await route.fulfill({ contentType: 'application/json', body: queryReply(route, body) })
  })
  return state
}

test('service logs reuse the original window and cursor when retrying an older page', async ({ page }) => {
  await stub(page)
  const pages: ReturnType<typeof queryBody>[] = []
  await page.route('**/api/v1/query/execute', async route => {
    if (queryUrl(route.request()).pathname !== '/api/v1/query') return route.fallback()
    const query = queryBody(route.request())
    pages.push(query)
    if (pages.length === 2) return route.fulfill({ status: 503 })
    const rows = Array.from({ length: query.cursor ? 1 : 500 }, (_, index) => ({
      trace_id: 'trace', span_id: String(query.cursor ? 501 : index), timestamp: Date.now() - index,
      event_names: ['log'], event_timestamps: [], event_attributes: ['{}'],
    }))
    const data = { rows, next_cursor: query.cursor ? null : 'older' }
    return route.fulfill({ contentType: 'application/json', body: queryReply(route, data) })
  })
  await page.goto('/services/payments?tab=logs')
  const logs = page.locator('.svc-tab-logs')
  await logs.locator('.slt-load-more').scrollIntoViewIfNeeded()
  await expect(logs.getByRole('alert')).toContainText('Could not load older logs')
  await logs.getByRole('button', { name: 'Retry' }).click()
  await expect(logs.locator('.slt-log-end')).toContainText('501 logs')
  expect(pages.map(p => p.cursor)).toEqual([undefined, 'older', 'older'])
  expect(pages[0].filters).toContainEqual({ field: 'event_names', op: '!=', value: '[]' })
  for (const request of pages.slice(1)) {
    expect(request.time_range).toEqual(pages[0].time_range)
    expect(request.filters).toEqual(pages[0].filters)
  }
})

test('service logs load without Overview and reuse it after opening it once', async ({ page }) => {
  const calls: string[] = []
  page.on('request', request => calls.push(queryUrl(request).pathname))
  const state = await stub(page)
  await page.goto('/services/payments?tab=logs')
  await expect(page.locator('.health-badge')).toHaveText('degraded')
  await expect.poll(() => calls.includes('/api/v1/query')).toBe(true)
  expect(state.intervals).toHaveLength(1)
  expect(calls.filter(path => path.startsWith('/api/v1/services/'))).toEqual(['/api/v1/services/signals'])
  const overview = page.getByRole('tab', { name: 'Overview' })
  await overview.click()
  await expect.poll(() => state.intervals.length).toBe(2)
  await page.getByRole('tab', { name: 'Logs' }).click()
  await overview.click()
  await expect(page.locator('.svc-stats-row')).toBeVisible()
  expect(calls.filter(path => path === '/api/v1/services/graph')).toHaveLength(1)
  expect(calls.filter(path => path === '/api/v1/services/overview')).toHaveLength(1)
  expect(calls.filter(path => path === '/api/v1/services/signals')).toHaveLength(1)
  expect(calls.filter(path => path === '/api/v1/features')).toHaveLength(1)
})

for (const [minutes, interval] of [[15, '1m'], [60, '1m'], [180, '5m'], [1440, '15m'], [10080, '1h']] as const) {
  test(`service overview loads a supported interval for ${minutes}m`, async ({ page }) => {
    const state = await stub(page)
    await page.goto(`/services/payments?t=${minutes}`)
    await expect(page.locator('.svc-stats-row')).toContainText('120')
    await expect(page.locator('.health-badge')).toHaveText('degraded')
    await expect(page.getByText('No service traffic was observed in this window.')).toHaveCount(0)
    await expect(page.locator('.svc-evidence-name').first()).toHaveText('POST /pay')
    const batches = state.reads.filter(url => url.pathname === '/api/v1/services/overview')
    expect(batches.map(url => Object.fromEntries(url.searchParams))).toEqual([{ service: 'payments', minutes: String(minutes), interval }])
    expect(state.intervals).toHaveLength(2)
    expect(state.intervals.every(value => value === interval)).toBe(true)
  })
}

test('a service query failure is unavailable, not zero traffic, and retry recovers', async ({ page }) => {
  const state = await stub(page)
  state.failSeries = true
  await page.goto('/services/payments?t=60')
  await expect(page.locator('.health-badge')).toHaveText('unavailable')
  await expect(page.locator('.svc-panel > [role="alert"]')).toContainText('Request and latency data could not be loaded')
  await expect(page.locator('.svc-stats-row')).toHaveCount(0)
  await expect(page.getByText('No service traffic was observed in this window.')).toHaveCount(0)
  state.failSeries = false
  await page.getByRole('button', { name: 'Retry service data' }).click()
  await expect(page.locator('.svc-stats-row')).toContainText('120')
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('a failed service map does not discard successful request data', async ({ page }) => {
  const state = await stub(page)
  state.failGraph = true
  await page.goto('/services/payments?t=60')
  await expect(page.locator('.svc-stats-row')).toContainText('120')
  await expect(page.getByRole('alert')).toContainText('service map could not be loaded')
  await expect(page.locator('.health-badge')).toHaveText('degraded')
})

test('expanded service charts retain thin strokes and synchronize the selected window', async ({ page }, testInfo) => {
  await stub(page, 50)
  await page.goto('/services/payments?t=60')
  const compact = page.getByRole('region', { name: 'Latency', exact: true })
  const compactLine = compact.locator('.ts-line').first()
  await expect(compactLine).toHaveCSS('stroke-width', '1.25px')
  const compactPlot = (await compact.locator('.ts-plot').boundingBox())!
  await page.getByRole('button', { name: 'Expand latency' }).click()
  const dialog = page.getByRole('dialog', { name: 'Request latency' })
  const expandedLine = dialog.locator('.ts-line').first()
  await expect(expandedLine).toHaveCSS('stroke-width', '1.25px')
  await expect(expandedLine).toHaveCSS('vector-effect', 'non-scaling-stroke')

  const plot = dialog.locator('.ts-plot')
  await plot.focus()
  await page.keyboard.press('Home')
  await expect(dialog.locator('.ts-readout-time')).toBeVisible()
  const plotRect = (await plot.boundingBox())!
  expect(plotRect.height).toBeGreaterThan(compactPlot.height)
  const readoutRect = (await dialog.locator('.ts-legend').boundingBox())!
  expect(readoutRect.y).toBeGreaterThanOrEqual(plotRect.y + plotRect.height)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
  await page.mouse.move(plotRect.x + plotRect.width * .10, plotRect.y + plotRect.height / 2)
  await page.mouse.down()
  await page.mouse.move(plotRect.x + plotRect.width * .35, plotRect.y + plotRect.height / 2, { steps: 4 })
  await page.mouse.up()
  await expect(dialog.getByRole('button', { name: 'Reset zoom' })).toBeEnabled()
  await expect(expandedLine).toHaveCSS('stroke-width', '1.25px')
  await page.mouse.move(plotRect.x + plotRect.width * .55, plotRect.y + plotRect.height / 2)
  await expect(dialog.locator('.ts-readout-time')).toBeVisible()
  await dialog.screenshot({ path: testInfo.outputPath('expanded-latency.png') })
  await dialog.getByRole('button', { name: 'Close expanded chart' }).press('Escape')
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('button', { name: 'Expand latency' })).toBeFocused()

  await page.getByRole('button', { name: 'Expand requests' }).click()
  const signals = page.getByRole('dialog', { name: 'Traffic and errors' })
  const requests = signals.getByRole('region', { name: 'Requests' })
  const errors = signals.getByRole('region', { name: 'Errors' })
  await expect(requests.locator('.ts-stacked-bar')).toHaveCount(47)
  const originalTicks = await requests.locator('.ts-axis-label--bottom').allTextContents()
  const requestsPlot = requests.locator('.ts-plot')
  await requestsPlot.focus()
  await page.keyboard.press('Home')
  await expect(errors.locator('.ts-readout-time')).toHaveText(await requests.locator('.ts-readout-time').innerText())
  const rect = (await requestsPlot.boundingBox())!
  await page.mouse.move(rect.x + rect.width * .07, rect.y + rect.height / 2)
  await page.mouse.down()
  await page.mouse.move(rect.x + rect.width * .35, rect.y + rect.height / 2, { steps: 4 })
  await page.mouse.up()
  await expect(signals.getByRole('button', { name: 'Reset zoom' })).toBeEnabled()
  const zoomTicks = await requests.locator('.ts-axis-label--bottom').allTextContents()
  expect(zoomTicks).not.toEqual(originalTicks)
  await expect(errors.locator('.ts-axis-label--bottom')).toHaveText(zoomTicks)
  await requestsPlot.focus()
  await page.keyboard.press('Home')
  await signals.screenshot({ path: testInfo.outputPath('linked-service-charts.png') })
  await signals.getByRole('button', { name: 'Reset zoom' }).click()
  await expect(requests.locator('.ts-axis-label--bottom')).toHaveText(originalTicks)
})

test('service overview batches eight reads and refreshes the visible window', async ({ page }) => {
  const state = await stub(page)
  state.signals.monitors.alerting = 1
  state.signals.slos.breaching = 1
  state.signals.anomaly_rules.firing = 2
  await page.goto('/services/payments?t=60')
  await expect(page.locator('.health-badge')).toHaveText('critical')
  await expect(page.locator('.svc-attach-sub')).toHaveText(['1 alerting', '1 breaching', 'none in window', '2 firing'])
  await expect(page.locator('.svc-time-series-meta')).toContainText('42 database calls')
  const reads = () => state.reads.map(url => url.pathname).filter(path =>
    /^\/api\/v1\/(services\/(?!tag-breakdown)|monitors$|slos$|anomaly-rules$|query\/timeseries$|deploys$|suggest\/service_name$)/.test(path))
  expect(reads().sort()).toEqual([
    '/api/v1/deploys', '/api/v1/query/timeseries', '/api/v1/query/timeseries', '/api/v1/services/graph',
    '/api/v1/services/overview', '/api/v1/services/signals', '/api/v1/suggest/service_name',
  ])
  await page.getByRole('tab', { name: 'Endpoints' }).click()
  await expect(page.locator('.ep-path')).toHaveText('/pay')
  await page.getByRole('tab', { name: 'Overview' }).click()
  await page.locator('.tp-trigger').click()
  await page.getByRole('button', { name: 'Last 3h', exact: true }).click()
  await expect.poll(() => state.reads.filter(url => url.pathname.endsWith('/overview')).map(url => url.searchParams.get('minutes'))).toEqual(['60', '180'])
  expect(reads().filter(path => path.endsWith('/signals'))).toHaveLength(1)
  state.signals.monitors.alerting = 0
  state.signals.slos.breaching = 0
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(page.locator('.health-badge')).toHaveText('degraded')
  await expect.poll(() => reads().filter(path => path.endsWith('/overview')).length).toBe(3)
  expect(reads().filter(path => path.endsWith('/signals'))).toHaveLength(2)
  expect(reads()).not.toContain('/api/v1/services/endpoints')
})

test('tables reuse the in-flight overview except for operations and log messages', async ({ page }) => {
  const state = await stub(page)
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/v1/services/overview?*', async route => {
    await pending
    await route.fallback()
  })
  const started = page.waitForRequest('**/api/v1/services/overview?*')
  await page.goto('/services/payments')
  await started
  await page.getByRole('tab', { name: 'Endpoints' }).click()
  await expect(page.locator('.ep-empty')).toHaveText('Loading…')
  release()
  await expect(page.locator('.ep-path')).toHaveText('/pay')
  await page.getByRole('button', { name: 'Operations', exact: true }).click()
  await expect(page.getByText('No operations in this window')).toBeVisible()
  await page.getByRole('button', { name: 'Top Errors', exact: true }).click()
  await expect(page.locator('.err-badge')).toHaveText('503')
  await page.getByRole('button', { name: 'By message' }).click()
  await expect(page.getByText('No error/warn logs in this window')).toBeVisible()
  expect(state.reads.filter(url => /\/services\/(endpoints|errors)$/.test(url.pathname)).map(url => url.searchParams.get('mode'))).toEqual(['operation', 'message'])
})

test('an Endpoints deep link fetches just the selected table', async ({ page }) => {
  const state = await stub(page)
  await page.goto('/services/payments?tab=endpoints')
  await expect(page.getByText('No HTTP endpoints in this window')).toBeVisible()
  const tables = state.reads.filter(url => url.pathname.startsWith('/api/v1/services/') && !url.pathname.endsWith('/signals'))
  expect(tables.map(url => url.pathname)).toEqual(['/api/v1/services/endpoints'])
  expect(tables[0]!.searchParams.get('mode')).toBe('server')
})

test('a partial overview keeps successful panels and retries only the missing table when opened', async ({ page }) => {
  const state = await stub(page)
  state.overview.endpoint_errors = null
  state.overview.meta.partial = true
  await page.goto('/services/payments')
  await expect(page.getByRole('alert')).toContainText('Some overview panels')
  await expect(page.locator('.svc-evidence-name').last()).toHaveText('Unavailable')
  await page.getByRole('tab', { name: 'Endpoints' }).click()
  await expect(page.locator('.ep-path')).toHaveText('/pay')
  expect(state.reads.filter(url => /\/services\/(endpoints|errors)$/.test(url.pathname))).toHaveLength(0)
  await page.getByRole('button', { name: 'Top Errors', exact: true }).click()
  await expect(page.getByText('No errors in this window')).toBeVisible()
  expect(state.reads.filter(url => url.pathname.endsWith('/services/errors'))).toHaveLength(1)
})

function serviceMapFixture() {
  const nodes = ['gateway', 'articles', 'media', 'notifications', 'payments', 'users'].map((service_name, i) => ({
    service_name, request_count: 180000 / (i + 1), error_count: [6660, 900, 0, 6700, 750, 90][i]!,
    avg_duration_ms: 60, p50_ms: 0.1, p95_ms: 267.4, p99_ms: 1750,
  }))
  const edges = nodes.slice(1).map((n, i) => ({
    source: 'gateway', target: n.service_name, request_count: [9000, 2500, 4800, 1800, 3600][i]!,
    error_count: [180, 2, 600, 8, 0][i]!, avg_duration_ms: 116.2,
  }))
  return { nodes, edges }
}

test('service map uses traffic speed, preserves the layout on refresh and inspects calls', async ({ page }, testInfo) => {
  const state = await stub(page)
  const map = state.graph = serviceMapFixture()
  await page.goto('/services?view=graph')
  const graph = page.getByRole('region', { name: 'Service map' })
  const gateway = graph.getByRole('button', { name: /^Inspect gateway/ })
  const fast = graph.getByRole('button', { name: /gateway to articles/ })
  const slow = graph.getByRole('button', { name: /gateway to payments/ })
  await expect(gateway).toContainText('267.4ms')
  await expect(fast).toHaveAccessibleName(/2.5 calls\/s, 2.0% errors, 116.2ms average/)
  await expect(fast.locator('.track')).toHaveCSS('stroke-width', '2px')
  await expect(slow.locator('.track')).toHaveCSS('stroke-width', '2px')
  const speed = (el: Element) => parseFloat(getComputedStyle(el).animationDuration)
  expect(await fast.locator('.flow').evaluate(speed)).toBeLessThan(await slow.locator('.flow').evaluate(speed))
  await graph.getByRole('button', { name: 'Pause flow' }).click()
  await expect(fast.locator('.flow')).toHaveCSS('animation-play-state', 'paused')
  await graph.screenshot({ path: testInfo.outputPath('service-map.png') })
  await gateway.press('Enter')
  const detail = page.getByRole('complementary', { name: 'Map details' })
  await expect(detail).toContainText('1.75s')
  await detail.getByRole('button', { name: /articles/ }).click()
  await expect(detail).toContainText('gateway → articles')
  await expect(detail).toContainText('9,000')
  await page.keyboard.press('Escape')
  await expect(detail).toBeHidden()
  await expect(gateway).toBeFocused()
  await graph.getByRole('button', { name: 'Zoom in' }).click()
  const path = await fast.locator('.track').getAttribute('d')
  map.edges[0]!.request_count = 18_000
  map.nodes.reverse()
  map.edges.reverse()
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(fast).toContainText('5/s')
  await expect(fast.locator('.track')).toHaveAttribute('d', path!)
  await expect(graph.getByTitle('Reset zoom')).toHaveText('125%')
  await graph.getByRole('button', { name: 'Fit to view' }).click()
  await fast.locator('.rate').click()
  await expect(detail).toContainText('18,000')
  await detail.getByRole('button', { name: /Callee/ }).click()
  await expect(detail.getByRole('heading', { name: 'articles' })).toBeVisible()
  await detail.getByRole('button', { name: 'Open service' }).click()
  await expect(page).toHaveURL(/services\/articles\?t=60/)
})

test('service map search includes direct neighbors and respects reduced motion on small screens', async ({ page }, testInfo) => {
  const state = await stub(page)
  state.graph = serviceMapFixture()
  await page.setViewportSize({ width: 390, height: 840 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/services?view=graph')
  const graph = page.locator('.service-map')
  await expect(graph.locator('.flow').first()).toHaveCSS('animation-play-state', 'paused')
  await expect(graph.locator('.node')).toHaveCount(6)
  await expect(graph.getByRole('button', { name: 'Play flow' })).toBeVisible()
  await graph.screenshot({ path: testInfo.outputPath('mobile-map.png') })
  const input = graph.getByRole('searchbox')
  await input.fill('pAy')
  await expect(graph.locator('.node')).toHaveCount(2)
  await expect(graph.locator('.connection')).toHaveCount(1)
  await graph.getByRole('button', { name: /^Inspect payments/ }).click()
  await expect(graph.locator('.inspector')).toContainText('gateway')
  await graph.getByRole('button', { name: 'Close details' }).click()
  await input.fill('nothing-matches')
  await expect(graph).toContainText('No matching services')
  await graph.getByRole('button', { name: 'Clear search' }).click()
  await expect(graph.locator('.node')).toHaveCount(6)
  expect(await graph.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
})

test('service map distinguishes a failed query from an empty result and keeps the last good snapshot', async ({ page }) => {
  const state = await stub(page)
  state.failGraph = true
  await page.goto('/services?view=graph')
  await expect(page.getByText('Could not load the service map')).toBeVisible()
  state.failGraph = false
  const refresh = page.getByRole('button', { name: 'Refresh', exact: true })
  await refresh.click()
  await expect(page.getByText('No cross-service calls', { exact: true })).toBeVisible()
  state.failGraph = true
  await refresh.click()
  await expect(page.getByText(/Showing the last successful service map/)).toBeVisible()
  await expect(page.getByRole('button', { name: /^Inspect payments/ })).toBeVisible()
})

test('catalog and graph share fresh data while Refresh forces a new read', async ({ page }) => {
  const state = await stub(page)
  const reads: string[] = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname === '/api/v1/services/graph') reads.push(url.search)
  })
  await page.goto('/services?view=funnels')
  await expect(page.locator('.toggle-btn.active')).toHaveText('Funnels')
  expect(reads).toHaveLength(0)
  expect(state.reads.some(url => url.pathname.includes('/suggest/'))).toBe(false)
  for (const name of ['Catalog', 'Graph', 'Catalog', 'Funnels', 'Graph']) {
    await page.getByRole('button', { name, exact: true }).click()
    await expect(page.locator('.toggle-btn.active')).toHaveText(name)
  }
  expect(reads).toHaveLength(1)
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect.poll(() => reads.length).toBe(2)
})

test('catalog selection reuses fresh service data and Refresh skips hidden tabs', async ({ page }) => {
  const state = await stub(page)
  const reads = (path: string) => state.reads.filter(url => url.pathname === '/api/v1' + path).length
  await page.goto('/services')
  await expect(page.locator('tbody')).toContainText('120')
  await page.getByText('payments', { exact: true }).first().click()
  await expect(page.locator('.svc-stats-row')).toBeVisible()
  expect(reads('/suggest/service_name')).toBe(1)
  expect(reads('/services/graph')).toBe(1)
  for (const name of ['Spans', 'Logs', 'Funnels', 'Overview']) {
    await page.getByRole('tab', { name }).click()
  }
  await expect.poll(() => reads('/query')).toBe(2)
  expect(reads('/funnels')).toBe(1)
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect.poll(() => reads('/services/overview')).toBe(2)
  expect(reads('/services/graph')).toBe(2)
  expect(reads('/query')).toBe(2)
  expect(reads('/funnels')).toBe(1)
  await page.getByRole('tab', { name: 'Logs' }).click()
  await expect.poll(() => reads('/query')).toBe(3)
})
