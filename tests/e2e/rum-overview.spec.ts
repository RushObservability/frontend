import { expect, test } from '@playwright/test'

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

test('analytics waits for the new window before requesting page endpoints', async ({ page }) => {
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
})
