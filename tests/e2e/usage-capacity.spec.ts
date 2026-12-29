import { test, expect, type Page } from '@playwright/test'

async function stub(page: Page) {
  const calls: string[] = []
  const statsBodies: unknown[] = []
  const gauges = { age: 0, storageValid: 1 }
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.slice('/api/v1'.length)
    if (/^\/(usage|stats|system|ingest)/.test(path)) calls.push(path)
    let json: unknown = {}
    if (path === '/auth/me') json = { user: { id: 'admin', username: 'admin', role: 'admin' } }
    if (path === '/tenants') json = { tenants: [{ id: 'default', name: 'default', enabled: true }] }
    if (path === '/usage') json = { usage: [], total: 0, unused: [], cardinality: [] }
    if (path === '/usage/summary') json = { totals: { events_count: 120, bytes_count: 240 }, signals: {} }
    if (path.endsWith('breakdown')) json = { buckets: [] }
    if (path === '/usage/tenants') json = { tenants: [] }
    if (path === '/stats') {
      statsBodies.push(route.request().postDataJSON())
      const signal = { total_events: 10, events_per_sec: 1, events_today: 30 }
      json = {
        metrics: { total_datapoints: 10, datapoints_per_sec: 1, unique_series: 2 },
        logs: signal, spans: signal, storage: [{ bytes_on_disk: 789, total_rows: 40 }],
      }
    }
    if (path === '/ingest/buffer') json = { pending_bytes: 10, pending_count: 1, max_bytes: 100, used_pct: 10, oldest_age_secs: 0 }
    if (path === '/system/metrics') {
      const now = Math.floor(Date.now() / 1000)
      return route.fulfill({ contentType: 'text/plain', body: [
        'rush_engine_last_run_timestamp{engine="stats_engine"} ' + (now - gauges.age),
        'rush_engine_last_run_timestamp{engine="other"} ' + now,
        'rush_ch_health_probe_valid{probe="storage_bytes"} ' + gauges.storageValid,
        'rush_ch_health_probe_valid{probe="storage_rows"} 1',
        'rush_stats_storage_bytes 456', 'rush_stats_storage_rows 45',
        'rush_ingest_spool_bytes 65', 'rush_ingest_spool_oldest_age_secs 2',
        'rush_ingest_spool_utilization_ratio 0.65',
      ].join('\n') })
    }
    await route.fulfill({ json })
  })
  return { calls, statsBodies, gauges }
}

test('Usage requests only the visible reports and keeps the stats snapshot independent of lookback', async ({ page }) => {
  const { calls, statsBodies } = await stub(page)
  await page.goto('/usage/metrics')
  await expect(page.locator('.usage-section--signal')).toBeVisible()
  expect(calls.sort()).toEqual(['/usage', '/usage/summary'])
  calls.length = 0
  await page.getByRole('button', { name: /^Ingest/ }).click()
  await expect(page.locator('.ingest-board')).toBeVisible()
  expect(calls.sort()).toEqual(['/usage/breakdown', '/usage/tenants'])
  calls.length = 0
  await page.getByRole('button', { name: 'Overview', exact: true }).click()
  await expect(page.locator('.stats-snapshot')).toContainText('last hour')
  await expect(page.locator('.usage-overview-ingest-panel')).toBeVisible()
  expect(calls.sort()).toEqual(['/ingest/buffer', '/stats', '/usage/tenant-breakdown'])
  await page.getByRole('button', { name: '90d' }).click()
  await expect.poll(() => calls.filter(path => path === '/usage/tenant-breakdown').length).toBe(2)
  expect(statsBodies).toEqual([{}])
})

test('Usage preserves the selected tenant and lookback across tabs and browser history', async ({ page }) => {
  const { calls } = await stub(page)
  await page.goto('/usage/metrics')
  const tenant = page.getByLabel('Ingest tenant')
  await tenant.selectOption('default')
  const week = page.getByRole('button', { name: '7d', exact: true })
  await week.click()
  await expect(page.locator('.usage-section--signal')).toBeVisible()
  expect(calls.filter(p => p === '/usage')).toHaveLength(3)
  calls.length = 0
  for (const label of ['Logs', 'APM', 'Metrics']) {
    await page.locator('.usage-subnav-label').filter({ hasText: label }).click()
    await expect(page.locator('.usage-subnav-item.active')).toContainText(label)
  }
  await page.goBack()
  await expect(page.locator('.usage-subnav-item.active')).toContainText('APM')
  await expect(tenant).toHaveValue('default')
  await expect(week).toHaveAttribute('aria-pressed', 'true')
  expect(calls).toEqual([])
  await page.getByRole('button', { name: 'Overview', exact: true }).click()
  await expect(page.locator('.usage-overview-ingest-panel')).toBeVisible()
  expect(calls.sort()).toEqual(['/ingest/buffer', '/stats', '/usage/breakdown'])
})

test('Capacity uses fresh gauges and falls back only for missing or stale data', async ({ page }) => {
  await page.clock.install()
  const { calls, gauges } = await stub(page)
  await page.goto('/capacity')
  await expect(page.locator('.capacity-page')).toContainText('456 B')
  await expect(page.locator('.capacity-page')).toContainText('65.0%')
  expect(calls).toEqual(['/system/metrics'])
  gauges.storageValid = 0
  await page.locator('.capacity-refresh').click()
  await expect(page.locator('.capacity-page')).toContainText('789 B')
  expect(calls.slice(1)).toEqual(['/system/metrics', '/stats'])
  await page.clock.fastForward(3_000) // Expire the short-lived stats response cache.
  gauges.age = 90
  gauges.storageValid = 1
  await page.locator('.capacity-refresh').click()
  await expect(page.locator('.capacity-page')).toContainText('10.0%')
  expect(calls.slice(3).sort()).toEqual(['/ingest/buffer', '/stats', '/system/metrics'])
})

test('Usage keeps the chart visible on phones and separates the selected window from the snapshot', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await stub(page)
  await page.route('**/usage/tenant-breakdown?**', route => route.fulfill({ json: {
    buckets: [{ timestamp: new Date(Date.now() - 3600000).toISOString(), tenants: { default: { events_count: 42, bytes_count: 5242880 } } }],
  } }))
  await page.goto('/usage')
  const plot = page.locator('.usage-overview-ingest-panel .ts-plot')
  await expect(plot).toBeVisible()
  expect((await plot.boundingBox())!.height).toBeGreaterThan(100)
  await expect(page.locator('.usage-overview-ingest-panel')).toContainText('MiB')
  await page.getByRole('button', { name: '7d', exact: true }).click()
  await expect(page.locator('.stats-snapshot')).toContainText('last hour')
  await page.getByRole('button', { name: /Storage details/ }).click()
  await expect(page.locator('.storage-detail-panel')).toContainText('789 B')
  expect(await page.locator('.storage-table').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
})

test('Usage keeps a late label breakdown from replacing another metric', async ({ page }) => {
  await stub(page)
  await page.route('**/api/v1/usage?**', route => route.fulfill({ json: {
    usage: [], total: 0, unused: [], cardinality: ['first', 'second'].map(metric_name => ({ metric_name, series_count: 100, label_count: 1 })),
  } }))
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route('**/usage/cardinality/**', async route => {
    const first = route.request().url().includes('/first')
    if (first) await pending
    await route.fulfill({ json: { total_series: 100, labels: [{ label_key: first ? 'old_label' : 'current_label', unique_values: 100 }] } })
  })
  await page.goto('/usage/metrics')
  const response = page.waitForResponse(r => r.url().includes('/cardinality/first'))
  await page.getByRole('button', { name: 'first', exact: true }).press('Enter')
  await page.getByRole('button', { name: 'second', exact: true }).press('Enter')
  await expect(page.getByText('current_label')).toBeVisible()
  release()
  await response
  await expect(page.getByText('current_label')).toBeVisible()
  await expect(page.getByText('old_label')).toHaveCount(0)
})

test('Capacity does not claim a healthy system when telemetry is unavailable', async ({ page }) => {
  await stub(page)
  await page.route('**/system/metrics', route => route.fulfill({ status: 503, body: '' }))
  await page.goto('/capacity')
  await expect(page.getByText('Capacity data unavailable', { exact: true })).toBeVisible()
  await expect(page.locator('.capacity-actions')).toHaveCount(0)
  await page.unroute('**/system/metrics')
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Building a read baseline' })).toBeVisible()
  await expect(page.getByRole('row', { name: /API memory/ })).toContainText('Unavailable')
  await page.getByRole('button', { name: 'Thresholds' }).click()
  await expect(page.getByRole('row', { name: /Read latency/ })).toContainText('3 samples')
})

test('Capacity prioritizes immediate action over watch items on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await stub(page)
  await page.route('**/system/metrics', route => route.fulfill({
    contentType: 'text/plain', body: 'rush_ch_max_disk_used_pct 76\nrush_process_cpu_utilization_ratio 0.95',
  }))
  await page.goto('/capacity')
  await expect(page.locator('.capacity-actions article').first()).toContainText('Act now')
  await expect(page.locator('.capacity-actions article').last()).toContainText('Watch')
  expect(await page.locator('.capacity-table').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
})
