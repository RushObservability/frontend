import { test, expect, type Page } from '@playwright/test'
import { queryUrl, queryBody, queryReply } from './query-contract'
import type { CountBucket, LogRecord, TraceResponse } from '../../src/types'

async function stubExplore(page: Page, firstLog?: Partial<LogRecord>) {
  const state = { metrics: null as Record<string, unknown>[] | null, latency: [] as Record<string, any>[], total: 410_936, kind: 'exact', summaryFails: false, searches: [] as Record<string, any>[], trace: null as TraceResponse | null, histogram: null as CountBucket[] | null }
  await page.route('**/api/v1/**', async route => {
    const path = queryUrl(route.request()).pathname
    let body: unknown = { views: [], services: [], buckets: [], keys: [], groups: [], values: [] }
    if (path === '/api/v1/auth/me') body = { user: { id: 'count-test', username: 'tester', role: 'admin' } }
    if (path === '/api/v1/tenants') body = { tenants: [{ id: 'default', name: 'default', enabled: true }] }
    if (path === '/api/v1/logs/context') body = { rows: [] }
    if (path.startsWith('/api/v1/traces/') && state.trace) body = state.trace
    if (path === '/api/v1/query/timeseries') {
      state.latency.push(queryBody(route.request()))
      if (state.metrics) body = { buckets: state.metrics }
    }
    if (path === '/api/v1/explore/search') {
      const query = queryBody(route.request())
      state.searches.push(query)
      if (query.include_summary && state.summaryFails) {
        await route.fulfill({ status: 503, body: 'Unavailable' })
        return
      }
      const logs = query.signal === 'logs'
      const timestamp = firstLog?.Timestamp ?? Date.now() * 1_000_000
      const rows = Array.from({ length: logs ? 500 : 100 }, (_, index) => logs ? {
        Timestamp: timestamp - index * 1_000_000, TimestampNs: String(timestamp - index * 1_000_000),
        ServiceName: 'payments', SeverityText: 'INFO', SeverityNumber: 9,
        TraceId: index === 0 ? state.trace?.trace_id ?? '' : '', SpanId: '', Body: `Payment event ${index}`, LogAttributes: {}, ResourceAttributes: {},
        ...(index === 0 ? firstLog : {}),
      } : {
        timestamp: timestamp - index * 1_000_000, trace_id: `trace-${index}`, span_id: `span-${index}`,
        parent_span_id: '', service_name: 'payments', service_version: '', environment: '', host_name: '',
        http_method: 'POST', http_path: '/payments', http_status_code: 200, duration_ns: 1_000_000,
        status: 'OK', attributes: '{}', event_timestamps: [], event_names: [], event_attributes: [],
        link_trace_ids: [], link_span_ids: [],
      })
      body = {
        signal: query.signal,
        count: query.include_summary ? { value: state.total, kind: state.kind } : { value: rows.length, kind: 'capped' },
        rows: query.include_rows ? rows : [], next_cursor: query.include_rows ? 'next-page' : null,
        summary: {
          histogram: state.histogram ?? [{ bucket: new Date(Math.floor(Date.now() / 60_000) * 60_000).toISOString().slice(0, 19).replace('T', ' '), count: state.total, error_count: 1_600 }],
          facets: {
            services: Array.from({ length: 9 }, (_, index) => ({ key: `service-${index}`, count: 1000 })),
            statuses: [{ key: 'error', count: 1_600 }, { key: 'warn', count: 3_800 }], methods: [],
          }, groups: [], interval_secs: 60,
        },
        errors: {}, query_stats: {},
      }
    }
    await route.fulfill({ contentType: 'application/json', body: queryReply(route, body) })
  })
  return state
}

test('Logs toolbar keeps the actions together and shows when the draft matches a saved query', async ({ page, context }, testInfo) => {
  await stubExplore(page)
  const saved: unknown[] = []
  await page.route('**/api/v1/saved-queries', async route => {
    if (route.request().method() === 'POST') {
      const query = { ...route.request().postDataJSON(), id: 'q1', owner_id: 'count-test', owner_name: 'tester', created_at: '2026-12-29 02:00:00' }
      saved.push(query)
      await route.fulfill({ json: query })
    } else {
      await route.fulfill({ json: { saved_queries: saved, groups: [] } })
    }
  })
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/?mode=logs')
  await expect(page.getByRole('listbox', { name: 'Log results' })).toContainText('Payment event 0')
  const toolbar = page.locator('.explore-toolbar')
  const actions = page.getByRole('group', { name: 'Query actions' })
  const buttons = actions.getByRole('button')
  await expect(buttons).toHaveCount(6)
  await expect(actions.getByRole('button', { name: 'Add to notebook' })).toBeVisible()
  await expect(actions.getByRole('button', { name: 'View keyboard shortcuts' })).toBeVisible()
  await toolbar.screenshot({ path: testInfo.outputPath('toolbar.png') })
  await actions.getByRole('button', { name: 'Export' }).click()
  await expect(page.locator('.export-title')).toHaveText('Export logs')
  await page.locator('.export-close').click()
  const share = actions.getByRole('button', { name: 'Share' })
  await share.click()
  await expect(share).toHaveAttribute('title', 'Link copied')
  const input = page.getByRole('textbox', { name: 'Search traces and logs' })
  const star = actions.getByRole('button', { name: /^Save/ })
  const query = 'service_name="api gateway" user_id="0019" timeout'
  await input.fill(query)
  await star.click()
  const form = page.getByRole('dialog', { name: 'Save query', exact: true })
  await form.getByPlaceholder('Checkout 5xx by region').fill('Gateway timeouts')
  await form.getByRole('button', { name: 'Save query', exact: true }).click()
  await expect(star).toHaveAccessibleName(/Saved as “Gateway timeouts”/)
  await expect(star.locator('svg')).not.toHaveCSS('fill', 'none')
  await input.fill('changed')
  await expect(star.locator('svg')).toHaveCSS('fill', 'none')
  await star.click()
  await page.getByRole('button', { name: 'Run Gateway timeouts' }).click()
  await expect(input).toHaveValue(query)
  await expect(star).toHaveAccessibleName(/Saved as “Gateway timeouts”/)
  await expect(page).toHaveURL(url => url.searchParams.get('q') === query)
  await page.reload()
  await expect(star).toHaveAccessibleName(/Saved as “Gateway timeouts”/)
  await toolbar.screenshot({ path: testInfo.outputPath('toolbar-saved.png') })
  await page.keyboard.press('Control+s')
  await expect(form).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(form).toBeHidden()
  await page.setViewportSize({ width: 390, height: 820 })
  await toolbar.screenshot({ path: testInfo.outputPath('toolbar-mobile.png') })
  await expect(actions).toBeInViewport({ ratio: 1 })
  expect(await buttons.evaluateAll(nodes => new Set(nodes.map(el => el.getBoundingClientRect().top)).size)).toBe(1)
  await actions.getByRole('button', { name: 'Query history' }).click()
  await expect(page.locator('.qh-dropdown')).toBeInViewport({ ratio: 1 })
  await page.keyboard.press('Escape')
  await expect(page.locator('.qh-dropdown')).toBeHidden()
})

test('log results render, scroll, and filter without recursive Vue updates', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  // The preview server does not generate Docker's runtime configuration asset.
  await page.route('**/runtime-config.js', route => route.fulfill({ contentType: 'application/javascript', body: '' }))
  await stubExplore(page)
  await page.goto('/?mode=logs&t=60')
  const results = page.getByRole('listbox', { name: 'Log results' })
  await expect(results).toContainText('Payment event 0')
  await results.hover()
  await page.mouse.wheel(0, 500)
  await expect(results.locator('[data-virtual-index="0"]')).toHaveCount(0)
  await page.getByRole('textbox', { name: 'Search traces and logs' }).fill('service_name=payments')
  await page.getByRole('button', { name: 'Run', exact: true }).click()
  await expect(results).toContainText('Payment event 0')
  await page.getByRole('button', { name: 'About Log volume' }).focus()
  expect(errors).toEqual([])
})

for (const mode of ['logs', 'traces', 'spans']) {
  for (const width of [1440, 390]) {
    test(`${mode} volume inspection stays outside the bars at ${width}px`, async ({ page }, testInfo) => {
      const state = await stubExplore(page)
      const now = Math.floor(Date.now() / 60_000) * 60_000
      state.histogram = Array.from({ length: 60 }, (_, index) => ({
        bucket: new Date(now - (59 - index) * 60_000).toISOString().slice(0, 19).replace('T', ' '),
        count: index === 30 ? 9_500 : 1_000 + (index % 5) * 200,
        error_count: index === 30 ? 500 : 0,
      }))
      await page.setViewportSize({ width, height: 1000 })
      await page.goto(`/?mode=${mode}&t=60`)
      const panel = page.locator('.signal-timeline')
      const plot = panel.locator('.timeline-bars')
      const readout = panel.locator('.timeline-readout-time')
      await expect(plot).toBeVisible()
      await plot.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
      const plotBox = (await plot.boundingBox())!
      for (const position of [0.01, 0.51, 0.99]) {
        await page.mouse.move(plotBox.x + plotBox.width * position, plotBox.y + plotBox.height / 2)
        await expect(readout).toBeVisible()
        await expect(panel.locator('.timeline-column--active')).toHaveCount(1)
        const detailsBox = (await readout.boundingBox())!
        expect(detailsBox.y).toBeGreaterThanOrEqual(plotBox.y + plotBox.height)
        expect(detailsBox.y).toBeGreaterThanOrEqual(0)
        const panelBox = (await panel.boundingBox())!
        expect(detailsBox.x).toBeGreaterThanOrEqual(panelBox.x)
        expect(detailsBox.x + detailsBox.width).toBeLessThanOrEqual(panelBox.x + panelBox.width)
        expect((await plot.boundingBox())!).toEqual(plotBox)
      }
      const spike = panel.locator('.timeline-column').filter({ has: page.locator('.timeline-stack') }).nth(30)
      await spike.hover()
      await expect(panel.locator('.timeline-readout')).toContainText('9,500')
      await expect(panel.locator('.timeline-readout')).toContainText('500')
      await page.screenshot({ path: testInfo.outputPath(`${mode}-volume-inspection-${width}.png`) })
      await page.mouse.move(plotBox.x, plotBox.y - 10)
      await expect(readout).toBeHidden()
      await plot.focus()
      await page.keyboard.press('Home')
      await expect(readout).toBeVisible()
      const firstTime = await readout.innerText()
      await page.keyboard.press('ArrowRight')
      await expect(readout).not.toHaveText(firstTime)
      await page.keyboard.press('Escape')
      await expect(readout).toBeHidden()
      await page.keyboard.press('End')
      await expect(readout).toBeVisible()
      await page.keyboard.press('Tab')
      await expect(readout).toBeHidden()
      // Inspecting a bucket must leave the drag target unobstructed.
      await plot.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
      const dragBox = (await plot.boundingBox())!
      await page.mouse.move(dragBox.x + dragBox.width * 0.2, dragBox.y + 30)
      await page.mouse.down()
      await page.mouse.move(dragBox.x + dragBox.width * 0.7, dragBox.y + 30)
      await expect(readout).toBeHidden()
      await expect(panel.locator('.timeline-selection')).toBeVisible()
      await page.mouse.up()
      await expect(panel.getByRole('button', { name: 'Reset zoom' })).toBeVisible()
    })
  }
}

for (const mode of ['traces', 'logs']) {
  test(`${mode} inline trace bars match the full trace service and error colors`, async ({ page }, testInfo) => {
    const state = await stubExplore(page)
    state.trace = {
      trace_id: 'trace-0', services: ['gateway', 'articles', 'payments'],
      duration_ns: 100_000_000, span_count: 6,
      spans: ['gateway', 'articles', 'payments', 'articles', 'payments', 'gateway'].map((service, index) => ({
        span_id: `span-${index}`, parent_span_id: '', service_name: service, service_version: '',
        timestamp: `2026-09-13 10:00:00.0${index}0000000`,
        duration_ns: 40_000_000, http_method: 'GET', http_path: `/work/${index}`,
        http_status_code: index === 5 ? 404 : 200,
        status: index === 3 ? 'ERROR' : index === 4 ? 'error' : 'OK',
        attributes: {}, events: [], children: [],
      })),
    }
    await page.goto(`/?mode=${mode}&t=60`)
    // Open the row preview without first opening the separate detail panel.
    await page.locator('.et-trace-link').first().click()
    const preview = page.locator('.inline-trace-preview')
    const bars = preview.locator('.tw-bar')
    await expect(bars).toHaveCount(6)
    await expect(bars.nth(0)).toHaveCSS('background-color', 'rgb(59, 130, 246)')
    await expect(bars.nth(1)).toHaveCSS('background-color', 'rgb(71, 184, 129)')
    await expect(bars.nth(2)).toHaveCSS('background-color', 'rgb(91, 141, 217)')
    await expect(preview.locator('.tw-row-error')).toHaveCount(3)
    const inlineColors = await bars.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).backgroundColor))
    expect(new Set(inlineColors.slice(3)).size).toBe(1)
    expect(inlineColors[3]).not.toBe(inlineColors[1])
    await preview.screenshot({ path: testInfo.outputPath(`${mode}-inline-trace-colors.png`) })

    await preview.getByRole('link', { name: 'View Full Trace' }).click()
    await expect(page).toHaveURL(/\/trace\/trace-0$/)
    const fullBars = page.locator('.tw-bar')
    await expect(fullBars).toHaveCount(6)
    expect(await fullBars.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).backgroundColor))).toEqual(inlineColors)
    const waterfall = page.getByRole('main').locator('.tw')
    const overview = waterfall.getByRole('img', { name: 'Whole trace overview' })
    await expect(overview).toHaveCount(0)
    await waterfall.getByRole('row').filter({ hasText: 'GET /work/1' }).click()
    await waterfall.getByRole('button', { name: 'Focus span' }).click()
    await expect(overview).toBeVisible()
    await expect(overview.locator('.tw-overview-range')).toBeVisible()
    await expect(waterfall.locator('.tw-readout')).toContainText('hidden')
    await waterfall.getByRole('button', { name: 'Reset zoom' }).click()
    await expect(fullBars).toHaveCount(6)
  })
}

test('log event totals use the full filtered time range instead of the 500 loaded rows', async ({ page }) => {
  const state = await stubExplore(page)
  await page.goto('/?mode=logs&t=60')
  const count = page.locator('.signal-timeline .timeline-total')
  await expect(count).toHaveText('410,936events')
  await expect(page.locator('.facet-showing')).toContainText('500 of 410,936 events')

  state.total = 12_345
  await page.locator('.search-input').first().fill('service_name=payments')
  await page.getByRole('button', { name: 'Run', exact: true }).click()
  await expect(count).toHaveText('12,345events')
  const queries = state.searches.slice(-2)
  expect(queries[0]?.time_range).toEqual(queries[1]?.time_range)
  expect(queries[0]?.filters).toEqual(queries[1]?.filters)
  expect(queries[0]?.filters).toContainEqual({ field: 'service_name', op: '=', value: 'payments' })

  state.total = 98_765
  await page.goto('/?mode=logs&t=360')
  await expect(count).toHaveText('98,765events')
  const range = state.searches.at(-1)!.time_range
  expect(new Date(range.to).getTime() - new Date(range.from).getTime()).toBe(360 * 60_000)
})

test('counts preserve capped and estimated indicators instead of presenting partial totals as exact', async ({ page }) => {
  const state = await stubExplore(page)
  state.summaryFails = true
  await page.goto('/?mode=logs')
  const count = page.locator('.signal-timeline .timeline-total')
  await expect(page.getByText('Summary partial', { exact: true })).toHaveAttribute('title', 'Summaries are temporarily unavailable. Results are still complete.')
  await expect(count).toHaveText('500+events')

  state.summaryFails = false
  state.kind = 'estimated'
  await page.getByRole('button', { name: 'Run', exact: true }).click()
  await expect(count).toHaveText('~410,936events')
})

test('the result count label follows spans, traces, and logs when switching modes', async ({ page }) => {
  const paths: string[] = []
  page.on('request', request => paths.push(new URL(request.url()).pathname))
  await stubExplore(page)
  await page.goto('/?mode=spans')
  const count = page.locator('.signal-timeline .timeline-total')
  await expect(page.locator('.stats-bar')).toHaveCount(0)
  await expect(count).toHaveText('410,936spans')
  await page.getByText('Traces only', { exact: true }).click()
  await expect(count).toHaveText('410,936traces')
  await expect(page.locator('.stats-bar')).toHaveCount(0)
  expect(paths).not.toContain('/api/v1/settings/log-views')
  await page.getByRole('button', { name: 'Logs', exact: true }).click()
  await expect(page.locator('.signal-timeline .timeline-total')).toHaveText('410,936events')
  expect(paths.filter(path => path === '/api/v1/settings/log-views')).toHaveLength(1)
  expect(paths.filter(path => path === '/api/v1/features')).toHaveLength(1)
  await expect(page.locator('.stats-bar')).toHaveCount(0)
})

for (const mode of ['traces', 'spans']) {
  test(`${mode} volume contains the former banner stats on desktop and mobile`, async ({ page }, testInfo) => {
    await stubExplore(page)
    await page.goto(`/?mode=${mode}&t=60`)
    const title = mode === 'traces' ? 'Trace volume' : 'Span volume'
    const panel = page.getByRole('region', { name: title, exact: true })
    const summary = panel.locator('.timeline-summary')
    await expect(page.locator('.stats-bar')).toHaveCount(0)
    await expect(summary.locator('.timeline-total')).toHaveText(`410,936${mode}`)
    const stats = summary.locator('.timeline-stat')
    await expect(stats.locator(':scope > span')).toHaveText(['Error rate', 'P50', 'P99', 'Services'])
    await expect(stats.filter({ hasText: 'Services' })).toHaveText('Services9')
    await expect(stats.filter({ hasText: 'P50' })).toHaveAttribute('title', `P50 of the 100 loaded ${mode}, not the full time range.`)
    await expect(stats.filter({ hasText: 'P99' }).locator('strong')).not.toHaveText('—')
    await page.screenshot({ path: testInfo.outputPath(`${mode}-volume-desktop.png`), fullPage: true })
    await page.setViewportSize({ width: 390, height: 844 })
    const bounds = await summary.boundingBox()
    for (const stat of await stats.all()) {
      const box = await stat.boundingBox()
      expect(box!.x + box!.width).toBeLessThanOrEqual(bounds!.x + bounds!.width + 1)
    }
    await page.screenshot({ path: testInfo.outputPath(`${mode}-volume-mobile.png`), fullPage: true })
  })
}

test('log volume consolidates full-range stats without a separate banner and wraps on mobile', async ({ page }, testInfo) => {
  await stubExplore(page)
  await page.goto('/?mode=logs&t=60')
  await expect(page.locator('.stats-bar')).toHaveCount(0)
  const panel = page.getByRole('region', { name: 'Log volume', exact: true })
  const summary = panel.locator('.timeline-summary')
  await expect(summary.locator('.timeline-total')).toHaveText('410,936events')
  const stats = summary.locator('.timeline-stat')
  await expect(stats).toHaveText(['Errors1,600', 'Warnings3,800', 'Error rate0.4%', 'Services9'])
  await expect(summary.getByText('Peak', { exact: true })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('log-volume-desktop.png'), fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(stats).toHaveText(['Errors1,600', 'Warnings3,800', 'Error rate0.4%', 'Services9'])
  const summaryBox = await summary.boundingBox()
  for (const stat of await stats.all()) {
    const box = await stat.boundingBox()
    expect(box!.x).toBeGreaterThanOrEqual(summaryBox!.x)
    expect(box!.x + box!.width).toBeLessThanOrEqual(summaryBox!.x + summaryBox!.width + 1)
  }
  await page.screenshot({ path: testInfo.outputPath('log-volume-mobile.png'), fullPage: true })
})

test('Shift+drag on the logs volume shows BubbleUp results in Logs mode', async ({ page }) => {
  const state = await stubExplore(page)
  const now = Math.floor(Date.now() / 60_000) * 60_000
  state.histogram = Array.from({ length: 60 }, (_, index) => ({
    bucket: new Date(now - (59 - index) * 60_000).toISOString().slice(0, 19).replace('T', ' '),
    count: 1_000, error_count: 0,
  }))
  const requests: Record<string, unknown>[] = []
  await page.route('**/api/v1/bubbleup', async route => {
    requests.push(route.request().postDataJSON())
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({
      selection_count: 120, baseline_count: 4_000,
      dimensions: [{ name: 'Severity', values: [{ value: 'ERROR', selection_count: 80, baseline_count: 200, selection_pct: 66, baseline_pct: 5, lift: 13 }] }],
    }) })
  })
  await page.goto('/?mode=logs&t=60')
  const plot = page.locator('.signal-timeline .timeline-bars')
  await expect(plot).toBeVisible()
  await plot.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
  const box = (await plot.boundingBox())!
  await page.keyboard.down('Shift')
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2, { steps: 4 })
  await page.mouse.up()
  await page.keyboard.up('Shift')
  const rail = page.getByRole('complementary', { name: 'Cohort comparison findings' })
  await expect(rail).toBeVisible()
  await expect(rail).toContainText('Severity')
  await expect(rail).toContainText('ERROR')
  expect(requests[0]).toMatchObject({ signal: 'logs', exclude_selection_from_baseline: true })
})

for (const mode of ['logs', 'traces']) {
  test('live refresh combines ' + mode + ' rows and summaries in a single Explore read', async ({ page }) => {
    const state = await stubExplore(page)
    await page.goto('/?mode=' + mode)
    await expect.poll(() => state.searches.length).toBe(2)
    await page.locator('button').filter({ hasText: /^\s*Live\s*$/ }).click()
    await expect.poll(() => state.searches.slice(2)).toEqual([
      expect.objectContaining({ include_rows: true, include_summary: true }),
    ])
    expect(state.latency).toHaveLength(0)
  })
}

test('latency loads on expansion for the displayed search, ignoring draft edits', async ({ page }) => {
  const state = await stubExplore(page)
  await page.goto('/?mode=traces')
  const toggle = page.locator('.scatter-panel-toggle')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(state.latency).toHaveLength(0)
  await page.getByRole('textbox', { name: 'Search traces and logs' }).fill('service_name=draft')
  await toggle.click()
  await expect.poll(() => state.latency.length).toBe(1)
  const { time_range, filters } = state.searches[0]!
  expect(state.latency[0]).toMatchObject({ time_range, filters, include_heatmap: true })
  await toggle.click()
  await page.getByRole('button', { name: 'Run', exact: true }).click()
  await expect.poll(() => state.searches.length).toBe(4)
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(state.latency).toHaveLength(1)
  await toggle.click()
  await expect.poll(() => state.latency.length).toBe(2)
  expect(state.latency[1]!.filters).toEqual(state.searches[2]!.filters)
})

test('log inspector separates the message and fields, preserving the original log and context', async ({ page, context }, testInfo) => {
  const service = 'k8s_opentelemetry-collector_dash0-operator-opentelemetry-collector-agent-daemonset-cc9nj_dash0-system_98f8c4c7-d776-4108-9446-e272f75fe202_0'
  const payload = {
    resource: {
      'k8s.cluster.name': 'orbstack',
      'k8s.cluster.uid': '610ce149-7a6b-452f-9c55-6d0d41ed958c',
      'k8s.container.name': 'opentelemetry-collector',
      'k8s.daemonset.name': 'dash0-operator-opentelemetry-collector-agent-daemonset',
      'k8s.namespace.name': 'dash0-system',
      'k8s.node.name': 'orbstack',
      'k8s.pod.name': 'dash0-operator-opentelemetry-collector-agent-daemonset-cc9nj',
      'service.name': 'dash0-operator-opentelemetry-collector-agent',
      'service.version': '0.162.0',
    },
    'otelcol.component.id': 'otlp_grpc/dash0/default_0',
    'otelcol.component.kind': 'exporter',
    'otelcol.signal': 'metrics',
    error: 'not retryable error: Permanent error: rpc error: code = Unauthenticated desc = invalid authentication token',
    dropped_items: 1503,
  }
  const timestamp = new Date('2026-12-29T01:42:07.921Z')
  await page.clock.setFixedTime(timestamp)
  const body = timestamp.toISOString() + '\terror\tinternal/queue_sender.go:57\tExporting failed. Dropping data.\t' + JSON.stringify(payload)
  const state = await stubExplore(page, {
    Timestamp: timestamp.getTime() * 1_000_000,
    ServiceName: service, SeverityText: 'ERROR', SeverityNumber: 17, Body: body,
    LogAttributes: { source: 'docker', stream: 'stderr' },
    ResourceAttributes: { 'container.id': 'a0ce91b8452d5588263a1a044d39ad160aae81ef3e8227137aa9b41626cfa237', 'container.name': service },
  })
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.addInitScript(() => localStorage.setItem('rush:v2:count-test:user:rush-theme', 'light'))
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/?mode=logs&t=60')
  await page.locator('[data-log-i="0"]').click()
  const dialog = page.getByRole('dialog', { name: 'Log details' })
  await expect(dialog.getByRole('heading', { name: 'Exporting failed. Dropping data.' })).toBeVisible()
  await expect(dialog.getByText(payload.error)).toBeVisible()
  await expect(dialog.getByText('internal/queue_sender.go:57')).toBeVisible()
  await expect(dialog.getByText('1503')).toBeVisible()
  await page.mouse.move(0, 0)
  await page.evaluate(() => document.fonts.ready)
  await dialog.screenshot({ path: testInfo.outputPath('desktop.png'), animations: 'disabled' })
  await dialog.getByRole('button', { name: 'Next log' }).click()
  await expect(dialog.getByRole('heading', { name: 'Payment event 1' })).toBeVisible()
  await page.keyboard.press('k')
  await expect(dialog.getByText('1503')).toBeVisible()
  await dialog.getByRole('button', { name: 'Context' }).click()
  await dialog.screenshot({ path: testInfo.outputPath('context.png'), animations: 'disabled' })
  await dialog.getByRole('button', { name: /Show surrounding logs/ }).click()
  const surrounding = page.getByRole('dialog', { name: 'Surrounding logs' })
  await expect(surrounding).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(surrounding).toBeHidden()
  await expect(dialog.getByRole('button', { name: /Show surrounding logs/ })).toBeEnabled()
  await dialog.getByRole('button', { name: 'Raw' }).click()
  await dialog.getByRole('button', { name: 'Format JSON' }).click()
  await dialog.screenshot({ path: testInfo.outputPath('formatted.png'), animations: 'disabled' })
  await dialog.getByRole('button', { name: 'Format JSON' }).click()
  await dialog.getByRole('button', { name: 'Overview' }).click()
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
  await dialog.screenshot({ path: testInfo.outputPath('dark.png'), animations: 'disabled' })
  await page.setViewportSize({ width: 390, height: 844 })
  await dialog.screenshot({ path: testInfo.outputPath('mobile.png'), animations: 'disabled' })
  expect(await dialog.locator('section').evaluate(el => el.scrollWidth <= el.clientWidth)).toBeTruthy()
  await dialog.getByRole('button', { name: 'Copy message' }).click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(body)
  await dialog.getByRole('button', { name: 'Raw' }).click()
  expect(await dialog.locator('pre').textContent()).toBe(body)
  await dialog.getByRole('button', { name: 'Wrap' }).click()
  await expect(dialog.locator('pre')).toHaveCSS('white-space', 'pre')
  await dialog.getByRole('button', { name: 'Format JSON' }).click()
  await expect(dialog.locator('pre')).toContainText('"dropped_items": 1503')
  await dialog.getByRole('button', { name: 'Overview' }).click()
  await dialog.getByRole('button', { name: 'Message · resource' }).click()
  const search = dialog.getByRole('searchbox')
  await search.pressSequentially('k8s')
  await expect(dialog.getByText('1503')).toHaveCount(0)
  await search.fill('NAMESPACE')
  await expect(dialog.getByText('dash0-system', { exact: true })).toBeVisible()
  await search.fill('unknown field')
  await dialog.getByRole('button', { name: 'Clear search' }).click()
  await dialog.getByRole('button', { name: 'Context' }).click()
  await expect(dialog.getByRole('button', { name: /Show surrounding logs/ })).toBeEnabled()
  await dialog.getByRole('button', { name: 'Overview' }).click()
  await search.fill('stderr')
  await dialog.getByRole('button', { name: 'Filter by stream' }).click()
  await expect(dialog).toBeHidden()
  await expect.poll(() => state.searches.at(-1)?.filters).toContainEqual({ field: 'log.stream', op: '=', value: 'stderr' })
  await page.locator('[data-log-i="1"]').click()
  await expect(dialog.getByRole('heading', { name: 'Payment event 1' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
})

test('log inspector retries a slim row and treats returned markup as text', async ({ page }) => {
  const log = {
    LogAttributes: undefined, ResourceAttributes: undefined, BlockNumber: '10', BlockOffset: '9', BodyHash: '1234',
    Body: 'Partial message', TraceId: 'trace123', SpanId: 'span123',
  }
  const state = await stubExplore(page, log)
  let requests = 0
  await page.route('**/api/v1/logs/detail', route => {
    if (++requests === 1) return route.fulfill({ status: 404, body: 'Detail unavailable' })
    return route.fulfill({ json: {
      Body: '{"message":"Request completed","user":"<img src=x>"}',
      LogAttributes: { team: 'on call' }, ResourceAttributes: {},
    } })
  })
  await page.goto('/?mode=logs&t=60')
  await page.locator('[data-log-i="0"]').click()
  const dialog = page.getByRole('dialog', { name: 'Log details' })
  await expect(dialog.getByRole('alert')).toContainText('Couldn’t load')
  await dialog.getByRole('button', { name: 'Retry' }).click()
  await expect(dialog.getByText('Request completed')).toBeVisible()
  await expect(dialog.getByText('<img src=x>')).toBeVisible()
  await expect(dialog.locator('img')).toHaveCount(0)
  await expect(dialog.getByRole('link', { name: /Full trace/ })).toHaveAttribute('href', '/trace/trace123')
  await page.setViewportSize({ width: 320, height: 670 })
  for (const area of ['header', 'nav', '.overview']) {
    expect(await dialog.locator(area).evaluate(el => el.scrollWidth <= el.clientWidth)).toBeTruthy()
  }
  await dialog.getByRole('button', { name: 'Filter by team' }).click()
  await expect.poll(() => state.searches.at(-1)?.filters).toContainEqual({ field: 'log.team', op: '=', value: 'on call' })
})

test('live refresh keeps the selected log stable and resumes on close', async ({ page }) => {
  await page.clock.install()
  const entry = { Body: 'Original event' }
  const state = await stubExplore(page, entry)
  await page.goto('/?mode=logs')
  await expect.poll(() => state.searches.length).toBe(2)
  entry.Body = 'First live event'
  await page.getByRole('button', { name: 'Live', exact: true }).click()
  const row = page.locator('[data-log-i="0"]')
  await expect(row).toContainText('First live event')
  await row.click()
  const dialog = page.getByRole('dialog', { name: 'Log details' })
  await expect(dialog.getByRole('status')).toContainText('Live updates paused')
  entry.Body = 'New live event'
  await page.clock.fastForward(15_000)
  await expect(dialog.getByRole('heading', { name: 'First live event' })).toBeVisible()
  expect(state.searches).toHaveLength(3)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await page.clock.fastForward(15_000)
  await expect(row).toContainText('New live event')
})

test('Explore opens the chosen default without changing the current investigation or overriding links', async ({ page }, testInfo) => {
  const state = await stubExplore(page)
  let featureLoads = 0
  await page.route('**/api/v1/features', route => {
    featureLoads++
    return route.fulfill({ json: { rum: true } })
  })
  await page.route('**/api/v1/rum/apps', route => route.fulfill({ json: { apps: [] } }))
  await page.route('**/api/v1/rum/query', route => route.fulfill({ json: { rows: [], total: 0 } }))
  const menu = page.getByRole('button', { name: 'Open user menu' })
  const picker = page.getByRole('combobox', { name: 'Default Explore view' })
  const signal = (name: string) => page.getByRole('group', { name: 'Signal type' }).getByRole('button', { name, exact: true })
  const home = page.getByRole('link', { name: 'Rush Observability home' })
  await page.goto('/')
  await expect(signal('APM')).toHaveAttribute('aria-pressed', 'true')
  await expect(picker).toHaveCount(0)
  await menu.click()
  await expect(picker).toHaveValue('global')
  await expect(picker.locator('option')).toHaveText(['Global (APM)', 'APM', 'Logs', 'RUM'])
  await picker.selectOption('logs')
  await expect(signal('APM')).toHaveAttribute('aria-pressed', 'true')
  await home.click()
  await expect(signal('Logs')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('[data-log-i="0"]')).toBeVisible()
  await page.locator('.explore-toolbar').screenshot({ path: testInfo.outputPath('logs.png') })
  state.searches.length = 0
  await page.goto('/')
  await expect(page.locator('[data-log-i="0"]')).toBeVisible()
  expect(state.searches.every(search => search.signal === 'logs')).toBe(true)
  await menu.click()
  await picker.selectOption('rum')
  await signal('APM').click()
  await expect(signal('APM')).toHaveAttribute('aria-pressed', 'true')
  await menu.click()
  await expect(picker).toHaveValue('rum')
  state.searches.length = 0
  featureLoads = 0
  await page.goto('/')
  await expect(signal('RUM')).toHaveAttribute('aria-pressed', 'true')
  await expect(page).toHaveURL(/\/explore\/rum/)
  expect(featureLoads).toBe(1)
  expect(state.searches).toHaveLength(0)
  await signal('APM').click()
  await expect(signal('APM')).toHaveAttribute('aria-pressed', 'true')
  await page.goto('/?mode=logs&q=checkout')
  await expect(signal('Logs')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('textbox', { name: 'Search traces and logs' })).toHaveValue('checkout')
  await page.goto('/?mode=spans')
  await expect(signal('APM')).toHaveAttribute('aria-pressed', 'true')
  await expect(page).toHaveURL(/mode=spans/)
  await home.click()
  await expect(signal('RUM')).toHaveAttribute('aria-pressed', 'true')
  await menu.click()
  await picker.selectOption('apm')
  await home.click()
  await expect(signal('APM')).toHaveAttribute('aria-pressed', 'true')
  await expect(page).toHaveURL(/mode=traces/)
})

test('Explore only offers enabled defaults and keeps the saved preference when it falls back', async ({ page }, testInfo) => {
  const state = await stubExplore(page)
  let rum = true
  const signals = { apm: true, logs: true, rum: true }
  await page.route('**/api/v1/features', route => route.fulfill({ json: { rum } }))
  await page.route('**/api/v1/tenants', route => route.fulfill({ json: { tenants: [{ name: 'default', enabled: true, signals }] } }))
  const menu = page.getByRole('button', { name: 'Open user menu' })
  const picker = page.getByRole('combobox', { name: 'Default Explore view' })
  await page.goto('/')
  await menu.click()
  await picker.selectOption('rum')
  rum = false
  await page.goto('/')
  await menu.click()
  await expect(picker).toHaveValue('global')
  await expect(picker.locator('option')).toHaveText(['Global (APM)', 'APM', 'Logs'])
  await expect(page.getByRole('button', { name: 'RUM', exact: true })).toHaveCount(0)
  rum = true
  signals.rum = false
  await page.goto('/')
  await menu.click()
  await expect(picker.locator('option')).toHaveText(['Global (APM)', 'APM', 'Logs'])
  // Finish the current APM search before counting requests from the logs-only page.
  await expect(page.locator('.et-row .et-col-time').first()).toBeVisible()
  signals.apm = false
  state.searches.length = 0
  await page.goto('/')
  await expect(page.locator('[data-log-i="0"]')).toBeVisible()
  await menu.click()
  await expect(picker).toHaveCount(0)
  expect(state.searches.every(search => search.signal === 'logs')).toBe(true)
  signals.rum = true
  await page.route('**/api/v1/rum/apps', route => route.fulfill({ json: { apps: [] } }))
  await page.route('**/api/v1/rum/query', route => route.fulfill({ json: { rows: [], total: 0 } }))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await menu.click()
  await expect(picker).toHaveValue('rum')
  await expect(picker.locator('option')).toHaveText(['Global (Logs)', 'Logs', 'RUM'])
  await expect(page).toHaveURL(/\/explore\/rum/)
  await page.locator('.user-dropdown').screenshot({ path: testInfo.outputPath('rum-mobile.png') })
})

test('a viewer inherits the global Explore default, can pin APM and can return to global', async ({ page }, testInfo) => {
  const state = await stubExplore(page)
  await page.route('**/api/v1/auth/me', route => route.fulfill({
    json: { user: { id: 'viewer', username: 'viewer', role: 'read' } },
  }))
  await page.route('**/api/v1/features', route => route.fulfill({ json: { rum: false, explore_default: 'logs' } }))
  const menu = page.getByRole('button', { name: 'Open user menu' })
  const picker = page.getByRole('combobox', { name: 'Default Explore view' })
  await page.goto('/')
  await expect(page.locator('[data-log-i="0"]')).toBeVisible()
  expect(state.searches.every(search => search.signal === 'logs')).toBe(true)
  await menu.click()
  await expect(picker.locator('option:checked')).toHaveText('Global (Logs)')
  await page.locator('.user-dropdown').screenshot({ path: testInfo.outputPath('account-default.png') })
  await picker.selectOption('apm')
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'APM', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await menu.click()
  await expect(picker).toHaveValue('apm')
  await picker.selectOption('global')
  await page.getByRole('link', { name: 'Rush Observability home' }).click()
  await expect(page.locator('[data-log-i="0"]')).toBeVisible()
  await menu.click()
  await expect(picker).toHaveValue('global')
  await picker.focus()
  await page.keyboard.press('Escape')
  await expect(menu).toBeFocused()
  await expect(picker).toHaveCount(0)
})

function articleTrace(): TraceResponse {
  const root = {
    service_name: 'gateway', service_version: '', span_id: 'span-0', parent_span_id: '',
    timestamp: '2026-12-29 02:49:06.181000000', http_method: 'DELETE', http_path: '/articles/:id',
    http_status_code: 403, duration_ns: 5_700_000, status: 'ERROR',
    attributes: { 'user.id': 'u-002', 'article.id': 'c79a3d9a-8419-4fbb-aca6-89451565150d', 'gateway.route': 'delete_article' },
    events: [{ timestamp: '2026-12-29 02:49:06.186000000', name: 'log', attributes: {
      'log.level': 'warn', 'log.message': '[gateway] user=u-002 role=editor tried to delete article=c79a3d9a-8419-4fbb-aca6-89451565150d',
    } }],
  }
  const children = [23, 14, 5200, 1, 28, 17].map((us, i) => ({
    ...root, span_id: 'child-' + i, parent_span_id: root.span_id,
    timestamp: '2026-12-29 02:49:06.' + [181005, 181037, 181070, 186285, 186301, 186342][i] + '000',
    http_method: '', http_path: i === 2 ? 'auth.check' : i === 3 ? '/articles/:id' : '/',
    http_status_code: 0, duration_ns: us * 1000, status: 'OK',
    attributes: { policy: 'article editors' }, events: [], children: [],
  }))
  return { trace_id: 'trace-0', duration_ns: root.duration_ns, span_count: 7, services: ['gateway'], spans: [{ ...root, children }] }
}

test('trace inspector connects an error, its event and the longest child without leaving the waterfall', async ({ page }, testInfo) => {
  const state = await stubExplore(page)
  state.trace = articleTrace()
  await page.setViewportSize({ width: 1640, height: 1024 })
  await page.goto('/?mode=traces')
  await page.locator('.et-row .et-col-time').first().click()
  const dialog = page.getByRole('dialog', { name: 'Span details' })
  await expect(dialog.getByRole('heading', { name: /DELETE.*articles/ })).toBeVisible()
  await expect(dialog.getByText(/role=editor/)).toBeVisible()
  await expect(dialog.getByRole('link', { name: 'Full trace' })).toHaveAttribute('href', '/trace/trace-0')
  await expect(dialog.getByText('Longest child').locator('..')).toContainText('91.2% of trace')
  await dialog.screenshot({ path: testInfo.outputPath('trace.png'), animations: 'disabled' })
  await dialog.getByRole('button', { name: 'View event' }).click()
  await dialog.getByText('Event attributes').click()
  await expect(dialog.locator('pre')).toContainText('log.level')
  await dialog.getByRole('button', { name: 'Span details', exact: true }).click()
  await dialog.getByRole('button', { name: /auth.check/ }).click()
  await expect(dialog.getByRole('row', { selected: true })).toContainText('auth.check')
  await expect(dialog.getByText(/% of trace/)).toContainText('91.2%')
  await dialog.getByRole('button', { name: 'Focus span' }).click()
  await expect(dialog.getByRole('button', { name: 'Reset zoom' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Reset zoom' }).click()
  await dialog.getByRole('button', { name: '1 error' }).click()
  await expect(dialog.getByRole('row', { selected: true })).toContainText('DELETE')
  await dialog.getByRole('button', { name: 'Collapse all' }).click()
  const find = dialog.getByRole('searchbox', { name: /Find a span/ })
  await find.fill('auth.check')
  await find.press('Enter')
  await expect(dialog.getByRole('row', { selected: true })).toContainText('auth.check')
  await find.clear()
  await dialog.getByRole('button', { name: /Attributes 1/ }).click()
  await dialog.getByRole('searchbox', { name: 'Search span attributes' }).fill('editors')
  await expect(dialog.getByText('article editors', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Back to original' }).click()
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
  await dialog.screenshot({ path: testInfo.outputPath('trace-dark.png'), animations: 'disabled' })
  await page.setViewportSize({ width: 390, height: 844 })
  await dialog.screenshot({ path: testInfo.outputPath('trace-mobile.png'), animations: 'disabled' })
  expect(await dialog.locator('.detail-panel-inner').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
})

test('trace inspector loads metrics only on demand and follows the selected service', async ({ page }, testInfo) => {
  const state = await stubExplore(page)
  state.trace = articleTrace()
  state.trace.spans[0]!.children[2]!.service_name = 'auth'
  state.trace.services.push('auth')
  state.metrics = Array.from({ length: 30 }, (_, i) => ({
    bucket: new Date(Date.UTC(2026, 11, 29, 2, 34 + i)).toISOString(),
    count: 10 + i, error_count: i === 15 ? 4 : 0, avg_duration_ms: 5, p50_ms: 3, p95_ms: 8 + i % 7, p99_ms: 15 + i % 9,
  }))
  await page.goto('/?mode=spans')
  await page.locator('.et-row .et-col-time').first().click()
  const dialog = page.getByRole('dialog', { name: 'Span details' })
  await expect(dialog.getByRole('treegrid')).toBeVisible()
  const calls = () => state.latency.flatMap(q => q.filters?.filter((f: any) => f.field === 'service_name').map((f: any) => f.value) ?? [])
  expect(calls()).toEqual([])
  await dialog.getByRole('button', { name: 'Metrics' }).click()
  await expect(dialog.getByText('735')).toBeVisible()
  await dialog.getByRole('row', { name: /auth.check/ }).click()
  await expect.poll(calls).toEqual(['gateway', 'auth'])
  await expect(dialog.getByText('735')).toBeVisible()
  await dialog.getByRole('region', { name: 'Service metrics' }).screenshot({ path: testInfo.outputPath('metrics.png') })
  await dialog.getByRole('button', { name: 'Context' }).click()
  await expect(dialog.getByRole('heading', { name: 'auth', exact: true })).toBeVisible()
})

test('trace inspector recovers a failed trace, copies IDs and filters by a complete attribute value', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const state = await stubExplore(page)
  state.trace = articleTrace()
  await page.route('**/api/v1/traces/trace-0', route => route.fulfill({ status: 404, json: { error: 'Trace not found' } }), { times: 1 })
  await page.goto('/?mode=spans')
  await page.locator('.et-row .et-col-time').first().click()
  const dialog = page.getByRole('dialog', { name: 'Span details' })
  await expect(dialog.getByRole('status')).toContainText('waterfall is unavailable')
  await expect(dialog.getByRole('button', { name: 'Copy span ID' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Retry' }).click()
  await dialog.getByRole('row', { name: /auth.check/ }).click()
  await dialog.getByRole('button', { name: 'Copy span ID' }).click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('child-2')
  await dialog.getByRole('button', { name: /Attributes 1/ }).click()
  await dialog.getByRole('button', { name: 'Filter by policy' }).click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(() => state.searches.at(-1)?.filters).toContainEqual({ field: 'attributes.policy', op: '=', value: 'article editors' })
})

test('trace inspector reveals off-screen spans on deep links and flags partial traces', async ({ page }) => {
  const state = await stubExplore(page)
  const trace = articleTrace()
  const root = trace.spans[0]!
  root.parent_span_id = '0000000000000000'
  root.children = Array.from({ length: 500 }, (_, i) => ({
    ...root.children[0]!, span_id: 'job-' + i, http_path: '/', span_name: 'process.' + i, status: i === 400 ? 'ERROR' : 'OK',
  }))
  root.children[1]!.children = [{ ...root.children[0]!, parent_span_id: 'job-1', span_id: 'nested', span_name: 'nested' }]
  state.trace = { ...trace, span_count: 502, truncated: true }
  await page.goto('/?mode=spans&trace=trace-0&span=job-499')
  const dialog = page.getByRole('dialog', { name: 'Span details' })
  const current = dialog.getByRole('row', { selected: true })
  await expect(dialog.getByRole('status')).toContainText('Partial trace')
  await expect(current).toContainText('process.499')
  await expect(current).toBeInViewport()
  expect(await dialog.getByRole('row').count()).toBeLessThan(80)
  await dialog.getByRole('button', { name: '2 errors' }).click()
  await expect(current).toContainText('DELETE')
  await expect(dialog.getByText('Root span')).toBeVisible()
  await dialog.getByRole('button', { name: 'Collapse all' }).click()
  await dialog.getByRole('button', { name: '2 errors' }).click()
  await expect(current).toContainText('process.400')
  await expect(dialog.getByRole('button', { name: 'Expand all' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Back to original' }).click()
  await expect(current).toContainText('process.499')
  await expect(page).toHaveURL(/span=job-499/)
})

test('trace inspector ignores a late response after switching traces', async ({ page }) => {
  const state = await stubExplore(page)
  const next = articleTrace()
  next.trace_id = 'trace-1'
  Object.assign(next.spans[0]!, {
    span_id: 'span-1', http_method: 'GET', http_path: '/health', http_status_code: 200, status: 'OK', children: [], events: [],
  })
  state.trace = next
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/v1/traces/trace-0', async route => {
    await gate
    await route.fulfill({ json: articleTrace() })
  })
  await page.goto('/?mode=spans')
  const rows = page.locator('.et-row .et-col-time')
  const dialog = page.getByRole('dialog', { name: 'Span details' })
  await rows.first().click()
  await expect(dialog.getByText('Loading waterfall…')).toBeVisible()
  await page.keyboard.press('Escape')
  await rows.nth(1).click()
  await expect(dialog.getByRole('heading', { name: /health/ })).toBeVisible()
  const late = page.waitForResponse('**/api/v1/traces/trace-0')
  release()
  await (await late).finished()
  await dialog.getByRole('button', { name: /Attributes 3/ }).click()
  await expect(dialog.getByRole('row', { selected: true })).toContainText('/health')
  await expect(dialog.getByRole('link', { name: 'Full trace' })).toHaveAttribute('href', '/trace/trace-1')
})

test('full trace keeps the inspected span and links attributes back to the trace time range', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const state = await stubExplore(page)
  state.trace = articleTrace()
  await page.goto('/?mode=traces')
  await page.locator('.et-row .et-col-time').first().click()
  const dialog = page.getByRole('dialog', { name: 'Span details' })
  await dialog.getByRole('row', { name: /auth.check/ }).click()
  await dialog.getByRole('link', { name: 'Full trace' }).click()
  await expect(page).toHaveURL(/\/trace\/trace-0\?span=child-2/)
  const main = page.getByRole('main')
  await expect(main.getByRole('row', { selected: true })).toContainText('auth.check')
  await expect(main.getByRole('heading', { level: 1 })).toContainText('/articles/:id')
  await expect(main.getByRole('link', { name: 'Full trace' })).toHaveCount(0)
  await main.getByRole('button', { name: 'Copy span ID' }).click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('child-2')
  await main.getByRole('button', { name: '1 error' }).click()
  await expect(page).toHaveURL(/span=span-0/)
  await main.getByRole('button', { name: 'Back to original' }).click()
  await expect(main.getByRole('row', { selected: true })).toContainText('auth.check')
  await main.getByRole('button', { name: 'Attributes 1' }).click()
  await main.getByRole('button', { name: 'Filter by policy' }).click()
  await expect.poll(() => state.searches.at(-1)?.filters).toContainEqual({ field: 'attributes.policy', op: '=', value: 'article editors' })
  expect(new URL(page.url()).searchParams.get('from')).toBe('2026-12-29T02:48:06.181Z')
})

test('full trace shows the page actions, service context and events at desktop and mobile widths', async ({ page }, testInfo) => {
  const state = await stubExplore(page)
  state.trace = articleTrace()
  state.trace.spans[0]!.children[2]!.service_name = 'auth'
  state.trace.services.push('auth')
  await page.route('**/api/v1/features', route => route.fulfill({ json: { rum: true, sre_agent: true } }))
  await page.route('**/api/v1/rum/trace/trace-0/session', route => route.fulfill({ json: {
    app_name: 'shop', session_id: 'browser-1', has_replay: true, timestamp: '2026-12-29 02:49:06.181',
  } }))
  await page.setViewportSize({ width: 1440, height: 1130 })
  await page.goto('/trace/trace-0')
  const main = page.getByRole('main')
  await expect(main.getByRole('link', { name: 'RUM session replay' })).toHaveAttribute('href', /shop\/sessions\/browser-1\?at=/)
  await expect(main.getByRole('button', { name: 'Investigate' })).toBeVisible()
  await expect(main.getByRole('treegrid')).toBeVisible()
  const service = main.getByRole('row').filter({ hasText: '23µs' }).locator('.tw-svc')
  expect(await service.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('full-trace.png'), animations: 'disabled' })
  await main.getByRole('button', { name: 'Add to notebook' }).click()
  await page.getByRole('dialog', { name: 'Add to notebook' }).getByRole('button', { name: 'Cancel' }).click()
  await main.getByRole('button', { name: 'Context' }).click()
  await expect(main.getByText('Error in gateway: DELETE /articles/:id returned 403')).toBeVisible()
  await main.getByRole('button', { name: /Longest span.*auth.check/ }).click()
  await expect(main.getByRole('row', { selected: true })).toContainText('auth.check')
  await main.getByRole('button', { name: 'Events 1' }).click()
  await main.getByRole('button', { name: /gateway.*DELETE/ }).click()
  await expect(main.getByRole('row', { selected: true })).toContainText('DELETE')
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: testInfo.outputPath('full-trace-mobile.png'), animations: 'disabled', fullPage: true })
  expect(await main.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await main.getByRole('button', { name: 'Investigate' }).click()
  await expect(page).toHaveURL(/\/investigate\?/)
  expect(new URL(page.url()).searchParams.get('ctx')).toContain('Total spans: 7')
})

test('full trace retries an unavailable trace and handles a missing linked span', async ({ page }) => {
  const state = await stubExplore(page)
  state.trace = articleTrace()
  await page.route('**/api/v1/traces/trace-0', route => route.fulfill({ status: 404, json: { error: 'Trace not found' } }), { times: 1 })
  await page.goto('/trace/trace-0?span=missing')
  const main = page.getByRole('main')
  await main.getByRole('button', { name: 'Retry' }).click()
  await expect(main.getByText('The requested span is missing from this trace.')).toBeVisible()
  await expect(main.getByRole('row', { selected: true })).toContainText('DELETE')
  await main.getByRole('button', { name: 'Metrics' }).click()
  await expect(main.getByText('No service metrics around this span.')).toBeVisible()
})

test('full trace expands all spans into the page and navigates distant rows without a nested scrollbar', async ({ page }) => {
  const state = await stubExplore(page)
  const trace = articleTrace()
  const root = trace.spans[0]!
  root.children = Array.from({ length: 500 }, (_, i) => ({
    ...root.children[0]!, span_id: 'op-' + i, http_path: 'operation.' + i,
  }))
  state.trace = { ...trace, span_count: 501 }
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/trace/trace-0?span=op-498')
  const grid = page.getByRole('treegrid')
  const current = grid.getByRole('row', { selected: true })
  await expect(current).toContainText('operation.498')
  await expect(current).toBeInViewport()
  const dimensions = await grid.evaluate(el => ({ height: el.clientHeight, overflow: el.scrollHeight - el.clientHeight }))
  expect(dimensions.height).toBeGreaterThanOrEqual(501 * 34)
  expect(dimensions.overflow).toBeLessThanOrEqual(1)
  expect(await grid.getByRole('row').count()).toBeLessThan(80)
  await current.press('Home')
  await expect(grid.getByRole('row', { name: /DELETE/ })).toBeFocused()
  await expect(grid.getByRole('row', { name: /DELETE/ })).toBeInViewport()
  await page.keyboard.press('End')
  const end = grid.getByRole('row', { name: /operation.499/ })
  await expect(end).toBeFocused()
  await expect(end).toBeInViewport()
  await page.keyboard.press('Enter')
  await expect(current).toContainText('operation.499')
  await page.mouse.move(500, 380)
  await page.mouse.wheel(0, -600)
  await expect.poll(() => grid.evaluate(el => el.scrollTop)).toBe(0)
  await expect(end).not.toBeInViewport()
})
