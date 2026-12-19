import { expect, test, type Page } from '@playwright/test'

const t0 = Date.parse('2026-12-18T10:00:00Z')
const ns = (ms: number) => ms * 1e6

// A minimal rrweb recording: meta, a full snapshot, then a click five seconds in.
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
            { type: 2, id: 4, tagName: 'head', attributes: {}, childNodes: [] },
            { type: 2, id: 5, tagName: 'body', attributes: {}, childNodes: [{ type: 3, id: 6, textContent: 'Cart' }] },
          ] },
        ],
      },
    },
  },
  { type: 3, timestamp: t0 + 5_000, data: { source: 2, type: 2, id: 5, x: 20, y: 20 } },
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
  await stub(page)
  await page.goto('/rum/shop/replay/sess-1?t=5500')
  await expect(page).toHaveURL(/\/rum\/shop\/sessions\/sess-1\?t=5500$/)
  await expect(page.getByRole('navigation', { name: 'RUM application' }).getByRole('link', { name: 'Sessions' })).toHaveClass(/is-current/)

  const timeline = page.getByRole('complementary', { name: 'Session timeline' })
  await expect(timeline.getByRole('button', { name: /Click button#pay/ })).toBeVisible()
  await expect(timeline.getByRole('button', { name: /POST https:\/\/api.example.com\/pay 502/ })).toBeVisible()
  await expect(timeline.getByRole('button', { name: /payments POST \/pay/ })).toBeVisible()
  await expect(page.getByText('0:05 / 0:20')).toBeVisible()
  await expect(timeline.locator('[aria-current="time"]')).toContainText('POST')
  await expect(page.locator('.rum-stage iframe')).toHaveCount(1)

  await timeline.getByRole('button', { name: /TypeError total is undefined/ }).click()
  await expect(page.getByText('0:06 / 0:20')).toBeVisible()
  await expect(timeline.locator('.st-frame-fn')).toHaveText('pay')
  await timeline.getByRole('button', { name: /Page view \/cart/ }).click()
  await expect(page.getByText('0:00 / 0:20')).toBeVisible()

  await page.getByRole('group', { name: 'Show kinds' }).getByRole('button', { name: 'Network' }).click()
  await expect(timeline.getByRole('button', { name: /POST https/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Delete replay' })).toBeVisible()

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
