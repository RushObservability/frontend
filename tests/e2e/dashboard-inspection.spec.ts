import { expect, test, type Page } from '@playwright/test'
import { queryReply, queryUrl } from './query-contract'

test.use({ timezoneId: 'UTC' })

async function setup(page: Page) {
  const calls: URL[] = []
  const panels = ['Throughput', 'Latency'].map((title, i) => ({
    id: String(i), title, widget_type: 'timeseries',
    query_config: { source: 'metrics', promql: i ? 'latency' : 'requests', filters: [] },
    display_config: { unit: i ? 'ms' : 'req/s', display_mode: i ? 'stacked-lines' : 'lines' },
    position: { col: i * 6 + 1, row: 1, col_span: 6, row_span: 4 },
  }))
  await page.route('**/api/v1/**', async route => {
    const request = route.request()
    const url = queryUrl(request)
    const path = url.pathname
    let body: unknown = { services: [], deploys: [], values: [], views: [] }
    if (path.endsWith('/auth/me')) body = { user: { id: 'tester', username: 'tester', role: 'admin' } }
    if (path.endsWith('/tenants')) body = { tenants: [{ id: 'default', name: 'default', enabled: true }] }
    if (path.endsWith('/dashboards/inspect')) body = {
      id: 'inspect', name: 'Overview', visibility: 'tenant', variables: [],
      defaults: { time_range_minutes: 60, refresh_interval_secs: 30 }, widgets: panels,
    }
    if (path.endsWith('/widgets/0') && request.method() === 'PUT') {
      Object.assign(panels[0]!, request.postDataJSON())
      body = panels[0]
    }
    if (path.endsWith('/query_range')) {
      calls.push(url)
      const start = Number(url.searchParams.get('start')), end = Number(url.searchParams.get('end'))
      const result = ['api', 'workers', 'cache'].map((service, i) => ({
        metric: { service }, values: [[start, String(i + 1)], [end, String((i + 1) ** 3)]],
      }))
      body = { status: 'success', data: { resultType: 'matrix', result } }
    }
    await route.fulfill({ contentType: 'application/json', body: queryReply(route, body) })
  })
  return { calls, panels }
}

test('legend isolates and compares series, sorts by value, and survives panel expansion', async ({ page }) => {
  await setup(page)
  await page.goto('/dashboards/inspect')
  const panel = page.locator('.widget-cell').first()
  const items = panel.locator('.ts-legend-item')
  const lines = panel.locator('.ts-line')
  await expect(lines).toHaveCount(3)
  const color = await lines.nth(1).evaluate(e => getComputedStyle(e).stroke)
  await expect(items.first().locator('.ts-legend-name')).toHaveCSS('text-decoration-line', 'none')
  await items.nth(1).click()
  await expect(items.first().locator('.ts-legend-name')).toHaveCSS('text-decoration-line', 'line-through')
  await expect(items.nth(1).locator('.ts-legend-name')).toHaveCSS('text-decoration-line', 'none')
  await expect(lines).toHaveCount(1)
  await expect(lines).toHaveCSS('stroke', color)
  await items.nth(2).click({ modifiers: ['ControlOrMeta'] })
  await expect(lines).toHaveCount(2)
  await panel.getByRole('button', { name: 'Show all' }).click()
  await expect(lines).toHaveCount(3)
  await panel.getByRole('button', { name: 'Series statistics' }).click()
  const expand = panel.getByRole('button', { name: 'Expand panel' })
  await expand.click()
  const dialog = page.getByRole('dialog', { name: 'Throughput' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Max', exact: true }).click()
  await expect(dialog.locator('tbody tr').first()).toContainText('cache')
  await expect(dialog.locator('tbody tr').first()).toContainText('27')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(expand).toBeFocused()
  await expect(panel.locator('tbody tr').first()).toContainText('cache')
  const stacked = page.locator('.widget-cell').nth(1)
  await stacked.locator('.ts-legend-item').last().click()
  await expect(stacked.locator('.ts-stacked-area')).toHaveCount(1)
})

test('drag zoom sends the same window to every panel, survives reload and resets to rolling time', async ({ page }) => {
  const { calls } = await setup(page)
  await page.goto('/dashboards/inspect?t=180')
  await expect(page.locator('.ts-plot')).toHaveCount(2)
  const box = (await page.locator('.ts-plot').first().boundingBox())!
  await page.mouse.move(box.x + .38 * box.width, box.y + 60)
  await page.mouse.down()
  await page.mouse.move(box.x + .8 * box.width, box.y + 60)
  await expect(page.locator('.ts-selection')).toBeVisible()
  await page.mouse.up()
  await expect(page.getByText('Auto-refresh paused')).toBeVisible()
  await expect.poll(() => calls.length).toBe(4)
  const url = new URL(page.url())
  const from = Date.parse(url.searchParams.get('from')!) / 1000
  const to = Date.parse(url.searchParams.get('to')!) / 1000
  expect(to - from).toBeGreaterThan(0)
  expect(to - from).toBeLessThan(180 * 60)
  await page.reload()
  await expect.poll(() => calls.length).toBe(6)
  await page.locator('.tp-trigger').click()
  const inputs = page.locator('input[type=datetime-local]')
  expect(Date.parse((await inputs.nth(0).inputValue()) + 'Z')).toBe(from * 1000)
  expect(Date.parse((await inputs.nth(1).inputValue()) + 'Z')).toBe(to * 1000)
  await page.locator('.tp-trigger').click()
  for (const call of calls.slice(2)) {
    expect(Number(call.searchParams.get('start'))).toBe(from)
    expect(Number(call.searchParams.get('end'))).toBe(to)
  }
  await page.getByRole('button', { name: 'Reset zoom' }).click()
  await expect(page.getByLabel('Auto-refresh interval')).toHaveValue('30')
  await expect(page.locator('.tp-trigger')).toHaveText('Last 3h')
  await expect.poll(() => calls.length).toBe(8)
  expect(new URL(page.url()).searchParams.has('from')).toBe(false)
})

test('custom dates use historical samples and invalid shared ranges do not request current data', async ({ page }) => {
  const { calls } = await setup(page)
  await page.goto('/dashboards/inspect?from=bad&to=2026-10-01')
  await expect(page.getByText(/Choose a valid time range/)).toBeVisible()
  expect(calls).toHaveLength(0)
  await page.locator('.tp-trigger').click()
  await page.locator('input[type=datetime-local]').nth(0).fill('2026-10-01T10:00')
  await page.locator('input[type=datetime-local]').nth(1).fill('2026-10-01T11:00')
  await page.getByRole('button', { name: 'Apply range' }).click()
  await expect.poll(() => calls.length).toBe(2)
  expect(Number(calls[0]!.searchParams.get('start'))).toBe(Date.parse('2026-10-01T10:00:00Z') / 1000)
  expect(Number(calls[0]!.searchParams.get('end'))).toBe(Date.parse('2026-10-01T11:00:00Z') / 1000)
})

test('the editor stores a table legend and reopens with the saved mode', async ({ page }) => {
  const { panels } = await setup(page)
  await page.goto('/dashboards/inspect')
  await page.getByRole('button', { name: 'Edit dashboard', exact: true }).click()
  const edit = page.locator('.widget-cell').first().getByTitle('Edit panel', { exact: true })
  await edit.click()
  await page.getByRole('tab', { name: 'Panel', exact: true }).click()
  await page.locator('#we-legend-mode').selectOption('table')
  await page.getByRole('button', { name: 'Apply changes' }).click()
  await expect.poll(() => panels[0]!.display_config).toMatchObject({ legend_mode: 'table' })
  await expect(page.locator('.widget-cell').first().locator('.legend-stats')).toBeVisible()
  await edit.click()
  await page.getByRole('tab', { name: 'Panel', exact: true }).click()
  await expect(page.locator('#we-legend-mode')).toHaveValue('table')
})
