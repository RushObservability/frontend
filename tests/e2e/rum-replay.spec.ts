import { expect, test, type Page } from '@playwright/test'

const t0 = Date.parse('2026-12-18T10:00:00Z')
const ns = (ms: number) => ms * 1e6

// A small rrweb recording with the kinds of styling a real page carries: an
// inlined <style>, an inlined stylesheet <link>, style attributes, and a style
// node plus a style attribute added by a mutation at 8 s.
const recording = [
  { type: 4, timestamp: t0, data: { href: 'https://shop.example.com/cart', width: 800, height: 600 } },
  {
    type: 2,
    timestamp: t0 + 10,
    data: {
      initialOffset: { left: 0, top: 0 },
      node: {
        type: 0, id: 1, childNodes: [
          { type: 1, id: 2, name: 'html', publicId: '', systemId: '' },
          { type: 2, id: 3, tagName: 'html', attributes: {}, childNodes: [
            { type: 2, id: 4, tagName: 'head', attributes: {}, childNodes: [
              { type: 2, id: 7, tagName: 'style', attributes: { _cssText: 'body { color: rgb(255, 0, 0); }' }, childNodes: [{ type: 3, id: 8, textContent: '' }] },
              { type: 2, id: 9, tagName: 'link', attributes: { rel: 'stylesheet', href: 'https://shop.example.com/app.css', _cssText: '.box { padding: 3px; }' }, childNodes: [] },
            ] },
            { type: 2, id: 5, tagName: 'body', attributes: { style: 'margin: 7px;' }, childNodes: [
              { type: 2, id: 10, tagName: 'div', attributes: { class: 'box' }, childNodes: [{ type: 3, id: 6, textContent: 'Cart' }] },
            ] },
          ] },
        ],
      },
    },
  },
  { type: 3, timestamp: t0 + 5_000, data: { source: 2, type: 2, id: 5, x: 20, y: 20 } },
  {
    type: 3,
    timestamp: t0 + 8_000,
    data: {
      source: 0,
      removes: [],
      texts: [],
      adds: [
        { parentId: 4, nextId: null, node: { type: 2, id: 11, tagName: 'style', attributes: {}, childNodes: [] } },
        { parentId: 11, nextId: null, node: { type: 3, id: 12, textContent: 'div { border-top: 2px solid rgb(0, 128, 0); }', isStyle: true } },
      ],
      attributes: [{ id: 10, attributes: { style: 'margin-left: 4px' } }],
    },
  },
  { type: 3, timestamp: t0 + 20_000, data: { source: 1, positions: [{ x: 30, y: 30, id: 5, timeOffset: 0 }] } },
]

const sessionEvents = [
  { Timestamp: ns(t0 + 5), EventType: 'pageview', PagePath: '/cart', DurationMs: 640, AppName: 'shop', SessionId: 'sess-1', UserId: 'u-42', BrowserName: 'Chrome', Attributes: '', TraceId: '' },
  { Timestamp: ns(t0 + 5_000), EventType: 'interaction', InteractionType: 'click', InteractionTarget: 'button#pay', Attributes: '', TraceId: '' },
  { Timestamp: ns(t0 + 5_200), EventType: 'resource', EventName: 'https://api.example.com/pay', DurationMs: 310, Attributes: '{"method":"POST","status":502}', TraceId: 'trace-pay' },
  { Timestamp: ns(t0 + 6_000), EventType: 'error', ErrorType: 'TypeError', ErrorMessage: 'total is undefined', ErrorStack: 'TypeError: total is undefined\n    at pay (https://shop.example.com/assets/app.js:10:5)', Attributes: '', TraceId: '' },
]

const session = {
  session_id: 'sess-1', user_id: 'u-42', anonymous_id: 'a-1', start: '2026-12-18 10:00:00.000', end: '2026-12-18 10:00:20.000',
  duration_ms: 20_000, entry_page: '/', exit_page: '/cart', page_views: 2, error_count: 1, frustration_count: 0,
  console_error_count: 0, click_count: 3, browser: 'Chrome', os: 'macOS', device: 'desktop', country: 'DE',
  environment: 'prod', has_replay: true, activity_score: 15,
}

/** Styles the replay iframe shows right now. */
function replayedStyles(page: Page, selector = '.rum-stage iframe') {
  return page.locator(selector).evaluate(frame => {
    const doc = (frame as HTMLIFrameElement).contentDocument!
    const body = getComputedStyle(doc.body)
    const box = getComputedStyle(doc.querySelector('.box')!)
    return { color: body.color, margin: body.marginTop, padding: box.paddingTop, border: box.borderTopWidth, indent: box.marginLeft }
  })
}

/** CSP problems a page reports: console errors and report-uri requests. */
function watchCsp(page: Page): string[] {
  const problems: string[] = []
  page.on('console', message => { if (message.text().includes('Content Security Policy')) problems.push(message.text()) })
  page.on('request', request => { if (request.url().includes('/csp-report')) problems.push(`report: ${request.url()}`) })
  return problems
}

async function stub(page: Page, requests: Array<{ path: string; method: string; body: unknown }> = []) {
  await page.route('**/api/v1/**', async route => {
    const request = route.request()
    const { pathname } = new URL(request.url())
    requests.push({ path: pathname, method: request.method(), body: request.postDataJSON?.() ?? null })
    const data = ({
      '/api/v1/auth/me': { user: { id: 'admin', username: 'admin', role: 'admin' } },
      '/api/v1/tenants': { tenants: [{ id: 'default', name: 'default', enabled: true }] },
      '/api/v1/rum/session/sess-1': { events: sessionEvents },
      '/api/v1/rum/session/sess-1/traces': { traces: [{ trace_id: 'trace-pay', timestamp: '2026-12-18 10:00:05.210', name: 'POST /pay', status: 'ERROR', http_status: 502, duration_ms: 290, service: 'payments' }] },
      '/api/v1/rum/replay/sess-1': { events: recording },
      '/api/v1/rum/sessions': { sessions: [session], total: 1 },
      '/api/v1/rum/analytics/breakdown': { rows: [{ value: '/cart', visitors: 2, sessions: 2, page_views: 3, bounce_rate: 0 }] },
      '/api/v1/rum/heatmap': {
        clicks: [{ x_pct: 0.5, y_px: 20, count: 3, fixed: false }],
        rage_clicks: [],
        scroll: [{ depth_pct: 0, sessions: 2 }, { depth_pct: 50, sessions: 1 }],
      },
      '/api/v1/rum/errors/fp-1': {
        fingerprint: 'fp-1', error_type: 'TypeError', message: 'total is undefined', count: 3, sessions: 2, users: 2,
        first_seen: '2026-12-18 09:00:00', last_seen: '2026-12-18 10:00:06', app_versions: ['1.4.0'], status: 'active',
        sample_stack: sessionEvents[3]!.ErrorStack, buckets: [],
        occurrences: [{ session_id: 'sess-1', timestamp: '2026-12-18 10:00:06.000', page_path: '/cart', user_id: 'u-42', trace_id: '', has_replay: true }],
      },
    } as Record<string, unknown>)[pathname] ?? {}
    await route.fulfill({ json: data })
  })
}

test('plays a session replay with a merged, playback-synced inspector', async ({ page }) => {
  const csp = watchCsp(page)
  await stub(page)
  await page.goto('/rum/shop/replay/sess-1?t=5500')
  await expect(page).toHaveURL(/\/rum\/shop\/sessions\/sess-1\?t=5500$/)
  await expect(page.getByRole('navigation', { name: 'RUM application' }).getByRole('link', { name: 'Sessions' })).toHaveAttribute('aria-current', 'location')

  const timeline = page.getByRole('complementary', { name: 'Session timeline' })
  await expect(timeline.getByRole('button', { name: /Click button#pay/ })).toBeVisible()
  await expect(timeline.getByRole('button', { name: /POST https:\/\/api.example.com\/pay 502/ })).toBeVisible()
  await expect(timeline.getByRole('button', { name: /payments POST \/pay/ })).toBeVisible()
  await expect(page.getByText('0:05 / 0:20')).toBeVisible()
  await expect(timeline.locator('[aria-current="time"]')).toContainText('POST')
  await expect(page.locator('.rum-stage iframe')).toHaveCount(1)
  // Recorded styles apply through CSSOM even though the app's CSP blocks inline styles.
  await expect.poll(() => replayedStyles(page)).toEqual({ color: 'rgb(255, 0, 0)', margin: '7px', padding: '3px', border: '0px', indent: '0px' })

  await timeline.getByRole('button', { name: /TypeError total is undefined/ }).click()
  await expect(page.getByText('0:06 / 0:20')).toBeVisible()
  await expect(timeline.locator('.st-frame-fn')).toHaveText('pay')
  await page.goto('/rum/shop/sessions/sess-1?t=9000')
  await expect(page.getByText('0:09 / 0:20')).toBeVisible()
  await expect.poll(() => replayedStyles(page)).toEqual({ color: 'rgb(255, 0, 0)', margin: '7px', padding: '3px', border: '2px', indent: '4px' })
  // Seeking back before the mutation rebuilds the snapshot and drops its styles again.
  await timeline.getByRole('button', { name: /Page view \/cart/ }).click()
  await expect(page.getByText('0:00 / 0:20')).toBeVisible()
  await expect.poll(() => replayedStyles(page)).toEqual({ color: 'rgb(255, 0, 0)', margin: '7px', padding: '3px', border: '0px', indent: '0px' })
  expect(csp).toEqual([])

  await page.getByRole('group', { name: 'Show kinds' }).getByRole('button', { name: 'Network' }).click()
  await expect(timeline.getByRole('button', { name: /POST https/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Delete replay' })).toBeVisible()

})

test('expands the replay and timeline to the full window and back', async ({ page }) => {
  await stub(page)
  await page.goto('/rum/shop/sessions/sess-1')
  const frame = page.locator('.rum-stage iframe')
  const width = async () => (await frame.boundingBox())?.width ?? 0
  // The 800 × 600 recording is scaled down to fit the page.
  await expect.poll(width).toBeLessThan(800)
  const inPage = await width()

  await page.getByRole('button', { name: 'Full window' }).click()
  const full = page.getByRole('dialog', { name: 'Session replay, full window' })
  const viewport = page.viewportSize()!
  expect(await full.boundingBox()).toEqual({ x: 0, y: 0, width: viewport.width, height: viewport.height })
  await expect(full.getByRole('complementary', { name: 'Session timeline' })).toBeVisible()
  await expect(full.getByRole('button', { name: 'Exit full window' })).toBeFocused()
  await expect.poll(width).toBeGreaterThan(inPage)

  await page.keyboard.press('Escape')
  await expect(full).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Full window' })).toBeFocused()
  await expect.poll(width).toBe(inPage)
})

test('lists sessions with filters and the frustration preset', async ({ page }) => {
  const requests: Array<{ path: string; method: string; body: unknown }> = []
  await stub(page, requests)
  await page.goto('/rum/shop/sessions')
  await expect(page.getByRole('link', { name: /Dec 18/ })).toBeVisible()
  await expect(page.getByText('Not watched yet')).toHaveCount(1)

  await page.getByLabel('Country').fill('DE')
  await page.getByRole('checkbox', { name: 'Has error' }).check()
  await expect(page).toHaveURL(/has_error=1/)
  await page.getByRole('button', { name: 'Apply' }).click()
  await expect(page).toHaveURL(/country=DE/)
  await expect.poll(() => requests.filter(r => r.path === '/api/v1/rum/sessions').at(-1)?.body).toMatchObject({
    app_name: 'shop', has_error: true, filters: [{ field: 'AppName', value: 'shop' }, { field: 'Country', value: 'DE' }],
  })

  await page.getByRole('button', { name: 'Frustration signals' }).click()
  await expect(page).toHaveURL(/preset=frustration/)
  await expect.poll(() => requests.filter(r => r.path === '/api/v1/rum/sessions').slice(-2).map(r => (r.body as { has_frustration?: boolean; has_error?: boolean })))
    .toEqual([expect.objectContaining({ has_frustration: true, sort: 'frustration' }), expect.objectContaining({ has_error: true, sort: 'frustration' })])

  await page.getByRole('link', { name: /Dec 18/ }).click()
  await expect(page).toHaveURL(/\/rum\/shop\/sessions\/sess-1$/)
  await page.goBack()
  await expect(page.getByText('Not watched yet')).toHaveCount(0)
})

test('session filters and lookback reset pagination in a single request', async ({ page }) => {
  await page.clock.install()
  await stub(page)
  const reads: Array<[number, boolean, number]> = []
  await page.route('**/api/v1/rum/sessions', route => {
    const { offset, has_error, time_range } = route.request().postDataJSON()
    const minutes = (Date.parse(time_range.to) - Date.parse(time_range.from)) / 60_000
    reads.push([offset, !!has_error, minutes])
    const total = minutes === 5 ? 1 : 51
    return route.fulfill({ json: { total, sessions: offset < total ? [{ ...session, user_id: 'user-' + minutes + '-' + offset }] : [] } })
  })
  await page.goto('/rum/shop/sessions?t=60')
  const next = page.getByRole('button', { name: 'Next', exact: true })
  await next.click()
  await expect(page.getByText('user-60-50')).toBeVisible()
  await page.clock.fastForward(3_000) // The old first page is no longer cached.
  await page.getByRole('checkbox', { name: 'Has error' }).check()
  await expect(page.getByText('user-60-0')).toBeVisible()
  expect(reads).toEqual([[0, false, 60], [50, false, 60], [0, true, 60]])

  await next.click()
  await expect(page.getByText('user-60-50')).toBeVisible()
  await page.locator('.tp-trigger').click()
  await page.getByRole('button', { name: 'Last 5m', exact: true }).click()
  await expect(page.getByText('user-5-0')).toBeVisible()
  await expect(page.locator('.rum-pager')).toHaveCount(0)
  expect(reads.slice(3)).toEqual([[50, true, 60], [0, true, 5]])
})

test('heatmaps resolve the new default path before looking for a replay', async ({ page }) => {
  await stub(page)
  const paths: string[] = []
  let topPage = '/cart'
  await page.route('**/api/v1/rum/analytics/breakdown', route => route.fulfill({ json: { rows: [{ value: topPage }] } }))
  await page.route('**/api/v1/rum/sessions', route => {
    paths.push(route.request().postDataJSON().filters.find((f: { field: string }) => f.field === 'PagePath').value)
    return route.fulfill({ json: { sessions: [] } })
  })
  await page.goto('/rum/shop/heatmaps?t=60')
  await expect(page.getByRole('meter', { name: 'Reached 50%' })).toBeVisible()
  topPage = '/checkout'
  await page.locator('.tp-trigger').click()
  const heatmap = page.waitForRequest(r => r.url().endsWith('/rum/heatmap') && r.postDataJSON().page_path === topPage)
  await page.getByRole('button', { name: 'Last 5m', exact: true }).click()
  await heatmap
  expect(paths).toEqual(['/cart', '/checkout'])
})

test('a heatmap URL can load its selected page even without a breakdown', async ({ page }) => {
  await stub(page)
  await page.route('**/api/v1/rum/analytics/breakdown', route => route.fulfill({ json: { rows: [] } }))
  await page.goto('/rum/shop/heatmaps?page=%2Fcart')
  await expect(page.getByRole('img', { name: '1 click spots on /cart' })).toBeVisible()
})

test('changes an error status and opens an occurrence at the error time', async ({ page }) => {
  const requests: Array<{ path: string; method: string; body: unknown }> = []
  await stub(page, requests)
  await page.goto('/rum/shop/errors/fp-1')
  await expect(page.getByRole('heading', { name: 'TypeError' })).toBeVisible()
  await page.getByRole('button', { name: 'Resolve' }).click()
  await expect(page.getByRole('button', { name: 'Reopen' })).toBeVisible()
  expect(requests.find(r => r.path === '/api/v1/rum/errors/fp-1/status')).toMatchObject({ method: 'POST', body: { app_name: 'shop', status: 'resolved' } })

  await page.getByRole('link', { name: 'Watch replay' }).click()
  await expect(page).toHaveURL(`/rum/shop/sessions/sess-1?at=${t0 + 6_000}`)
  await expect(page.getByText('0:06 / 0:20')).toBeVisible()
})

test('draws heatmap clicks over a styled replay snapshot', async ({ page }) => {
  const csp = watchCsp(page)
  const requests: Array<{ path: string; method: string; body: unknown }> = []
  await stub(page, requests)
  await page.goto('/rum/shop/heatmaps')
  await expect(page.getByLabel('Page')).toHaveValue('/cart')
  await expect(page.getByRole('img', { name: '1 click spots on /cart' })).toBeVisible()
  await expect.poll(() => replayedStyles(page, '.rum-heatmap-stage iframe')).toMatchObject({ color: 'rgb(255, 0, 0)', margin: '7px', padding: '3px' })
  await expect(page.getByRole('meter', { name: 'Reached 50%' })).toHaveAttribute('aria-valuenow', '50')
  // Clicks from other viewport widths would land on the wrong elements.
  expect(requests.filter(r => r.path === '/api/v1/rum/heatmap').at(-1)?.body).toMatchObject({ viewport_min: 720, viewport_max: 880 })
  expect(csp).toEqual([])
})
