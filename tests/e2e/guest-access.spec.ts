import { test, expect, type Page } from '@playwright/test'
import { queryUrl, queryReply } from './query-contract'

async function stub(page: Page, signedIn = false) {
  const tenants = ['default', 'payments', 'staging', 'security', 'disabled'].map(name => ({ id: name, name, enabled: name !== 'disabled' }))
  const state = { enabled: !signedIn, signedIn, calls: [] as string[], dashboardTenants: [] as string[],
    mode: 'selected', allowed: ['default'] }
  const user = { id: 'tester', username: 'operator', role: 'admin' }
  const dashboard = {
    id: 'shared', name: 'Service health', description: 'Shared dashboard', visibility: 'tenant',
    tags: [], variables: [], widgets: [], updated_at: new Date().toISOString(),
  }
  await page.route('**/api/v1/**', async route => {
    const path = queryUrl(route.request()).pathname.slice('/api/v1/'.length)
    state.calls.push(path)
    let body: unknown = { keys: [], users: [], links: [], skills: [], providers: [], mappings: [], sessions: [], services: [], views: [], buckets: [], groups: [], values: [], channels: [], deploys: [], monitors: [] }
    switch (path) {
      case 'auth/me':
        if (!state.signedIn && !state.enabled) return route.fulfill({ status: 401 })
        body = state.signedIn ? { user } : { user: null, guest: true, tenants: tenants
          .filter(t => t.enabled && (state.mode === 'all' || state.allowed.includes(t.name))).map(({ name }) => ({ name })) }
        break
      case 'auth/login': state.signedIn = true; body = { user }; break
      case 'auth/logout': state.signedIn = false; break
      case 'features':
        body = { explore_default: 'logs', rum: false, guest_access: state.signedIn ? state.enabled : undefined, max_time_range_secs: state.signedIn ? undefined : 604800 }
        break
      case 'settings/guest-access':
        if (route.request().method() === 'PUT') {
          const input = route.request().postDataJSON()
          state.enabled = input.enabled
          state.mode = input.tenant_mode ?? state.mode
          state.allowed = input.allowed_tenants ?? state.allowed
        }
        body = { guest_access: state.enabled, tenant_mode: state.mode, allowed_tenants: state.allowed }
        break
      case 'tenants': body = { tenants }; break
      case 'dashboards':
        state.dashboardTenants.push(route.request().headers()['x-rush-tenant'])
        body = { dashboards: [dashboard] }
        break
      case 'dashboards/shared': body = dashboard; break
      case 'explore/search':
        body = {
          signal: 'logs', count: { value: 1, kind: 'exact' },
          rows: [{ Timestamp: Date.now() * 1e6, ServiceName: 'payments', Body: 'Payment received', SeverityText: 'INFO', SeverityNumber: 9, TraceId: '', SpanId: '', LogAttributes: {}, ResourceAttributes: {} }],
          summary: { histogram: [], facets: { services: [], statuses: [], methods: [] }, groups: [], interval_secs: 60 },
          errors: {}, query_stats: {},
        }
        break
    }
    await route.fulfill({ contentType: 'application/json', body: queryReply(route, body) })
  })
  return state
}

test('guest can search, inspect shared dashboards and sign in to edit', async ({ page }) => {
  await page.addInitScript(() => { Object.assign(window, { __RUSH_CONFIG__: { rum: { enabled: true } } }) })
  const state = await stub(page)
  await page.goto('/')
  await expect(page.getByRole('listbox', { name: 'Log results' })).toContainText('Payment received')
  await expect(page.getByText('Read only', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: /^(Save|Export|Add to notebook|Query history)/ })).toHaveCount(0)
  await page.keyboard.press('s')
  await expect(page.getByRole('dialog', { name: 'Save query' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Settings' })).toHaveCount(0)
  await page.goto('/dashboards')
  await expect(page.getByRole('row', { name: /Service health/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /New dashboard|Export dashboard|Delete dashboard/ })).toHaveCount(0)
  await page.getByRole('row', { name: /Service health/ }).click()
  await expect(page).toHaveURL(/\/dashboards\/shared/)
  await expect(page.getByRole('heading', { name: 'Service health' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Edit dashboard|History|Add first panel/ })).toHaveCount(0)
  expect(state.calls.filter(path => ['tenants', 'license', 'saved-queries', 'frontend/telemetry'].includes(path))).toEqual([])
  await page.getByRole('link', { name: 'Sign in' }).click()
  await page.getByPlaceholder('Enter your username').fill('operator')
  await page.getByPlaceholder('Enter your password').fill('test')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(/\/dashboards\/shared/)
  await expect(page.getByRole('button', { name: 'Edit dashboard' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Sign in' })).toHaveCount(0)
})

test('administrator can enable guest access and sign out to the read-only view', async ({ page }) => {
  const state = await stub(page, true)
  await page.goto('/settings')
  const toggle = page.getByRole('switch', { name: 'Allow guests to browse' })
  await expect(toggle).not.toBeChecked()
  await page.locator('#guest-access + .toggle-slider').click()
  await expect(toggle).toBeChecked()
  await expect(page.getByText('Guest access enabled')).toBeVisible()
  expect(state.enabled).toBe(true)
  await page.getByRole('button', { name: 'Open user menu' }).click()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible()
  await expect(page.getByRole('listbox', { name: 'Log results' })).toBeVisible()
  state.enabled = false
  await page.reload()
  await expect(page).toHaveURL(/\/login/)
})

test('guest access switch supports the keyboard and rolls back a rejected change', async ({ page }) => {
  const state = await stub(page, true)
  await page.goto('/settings')
  const toggle = page.getByRole('switch', { name: 'Allow guests to browse' })
  await toggle.press('Space')
  await expect(page.getByText('Guest access enabled')).toBeVisible()
  await page.route('**/api/v1/settings/guest-access', route => route.fulfill({ status: 403, json: { error: 'Denied' } }))
  await toggle.press('Space')
  await expect(page.locator('#panel-general .save-error[role="alert"]')).toBeVisible()
  await expect(toggle).toBeChecked()
  expect(state.enabled).toBe(true)
})

test('admin can configure one tenant, multiple tenants or all before enabling access', async ({ page }) => {
  const state = await stub(page, true)
  await page.goto('/settings')
  const choices = page.getByRole('group', { name: 'Tenants guests can browse' })
  const save = page.getByRole('button', { name: 'Save tenant access' })
  const toggle = page.getByRole('switch', { name: 'Allow guests to browse' })
  await expect(choices.getByRole('checkbox', { name: 'default' })).toBeChecked()
  await expect(choices.getByText('disabled')).toHaveCount(0)
  await choices.getByRole('checkbox', { name: 'default' }).uncheck()
  await expect(save).toBeDisabled()
  await expect(toggle).toBeDisabled()
  await choices.getByRole('checkbox', { name: 'payments' }).check()
  await save.click()
  await expect(page.getByText('Tenant access saved')).toBeVisible()
  expect(state.allowed).toEqual(['payments'])
  expect(state.enabled).toBe(false)
  await page.reload()
  await expect(choices.getByRole('checkbox', { name: 'payments' })).toBeChecked()
  await choices.getByRole('checkbox', { name: 'staging' }).check()
  await toggle.press('Space')
  await expect(page.getByText('Guest access enabled')).toBeVisible()
  expect(state.allowed).toEqual(['payments', 'staging'])
  await page.getByRole('radio', { name: /All tenants/ }).check()
  await expect(choices).toHaveCount(0)
  expect(state.mode).toBe('selected')
  await save.click()
  await expect(page.getByText('Tenant access saved')).toBeVisible()
  expect(state.mode).toBe('all')
  expect(state.allowed).toEqual([])
  await page.reload()
  await expect(page.getByRole('radio', { name: /All tenants/ })).toBeChecked()
  await toggle.press('Space')
  await expect(page.getByText('Guest access disabled')).toBeVisible()
  expect(state.mode).toBe('all')
})

test('guest selection, links and reloads only use tenants offered by the server', async ({ page }) => {
  const state = await stub(page)
  state.allowed = ['payments', 'staging']
  await page.goto('/dashboards')
  const switcher = page.getByTitle('Switch tenant', { exact: true })
  await expect(switcher).toHaveText('payments')
  await expect(page.getByRole('row', { name: /Service health/ })).toBeVisible()
  expect(state.dashboardTenants).toEqual(['payments'])
  await page.setViewportSize({ width: 375, height: 720 })
  await expect(page.getByRole('link', { name: 'Sign in' })).toBeInViewport({ ratio: 1 })
  await switcher.click()
  await expect(page.getByRole('menuitem')).toHaveCount(2)
  await expect(page.getByRole('menuitem', { name: 'default' })).toHaveCount(0)
  await page.getByRole('menuitem', { name: 'staging' }).click()
  await expect(switcher).toHaveText('staging')
  await expect.poll(() => state.dashboardTenants.at(-1)).toBe('staging')
  await page.goto('/dashboards?tenant=payments')
  await expect(page).toHaveURL(/\/dashboards$/)
  await expect(switcher).toHaveText('payments')
  await expect.poll(() => state.dashboardTenants.at(-1)).toBe('payments')
  state.allowed = ['staging']
  await page.reload()
  await expect(switcher).toHaveText('staging')
  await switcher.click()
  await expect(page.getByRole('menuitem')).toHaveCount(1)
  await expect(page.getByRole('menuitem', { name: 'staging' })).toBeVisible()
  await expect.poll(() => state.dashboardTenants.at(-1)).toBe('staging')
  await page.goto('/dashboards?tenant=default')
  await expect(page).toHaveURL(/\/login/)
  expect(state.dashboardTenants).not.toContain('default')
  expect(state.calls).not.toContain('tenants')
  expect(state.calls).not.toContain('settings/guest-access')
})

test('an open guest tab picks up newly allowed tenants and removes revoked ones', async ({ page }) => {
  const state = await stub(page)
  await page.goto('/?mode=logs')
  const trigger = page.getByTitle('Switch tenant', { exact: true })
  await expect(trigger).toHaveText('default')
  await expect(page.getByRole('listbox', { name: 'Log results' })).toBeVisible()
  state.allowed = ['default', 'security']
  await trigger.click()
  await expect(page.getByRole('menuitem', { name: 'security' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'default' })).toBeVisible()
  state.allowed = ['default']
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page.getByRole('menuitem', { name: 'security' })).toHaveCount(0)
  await expect(page.getByRole('menuitem', { name: 'default' })).toBeVisible()
  state.allowed = ['security']
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(trigger).toHaveText('security')
  await expect(page).toHaveURL(/mode=logs/)
  expect(state.calls).not.toContain('tenants')
  expect(state.calls).not.toContain('auth/activity')
  state.enabled = false
  await trigger.click()
  await expect(page).toHaveURL(/\/login/)
})

test('a guest can switch both ways when session storage is unavailable', async ({ page }) => {
  const state = await stub(page)
  state.allowed = ['default', 'security']
  await page.addInitScript(() => {
    Object.defineProperty(window, 'sessionStorage', {
      get() { throw new DOMException('Storage blocked', 'SecurityError') },
    })
  })
  await page.goto('/dashboards')
  const trigger = page.getByTitle('Switch tenant', { exact: true })
  await expect(trigger).toHaveText('default')
  for (const name of ['security', 'default']) {
    await trigger.click()
    await page.getByRole('menuitem', { name, exact: true }).click()
    await expect(trigger).toHaveText(name)
    await expect.poll(() => state.dashboardTenants.at(-1)).toBe(name)
  }
  expect(state.dashboardTenants).toEqual(['default', 'security', 'default'])
})

test('guest can reach sign-in on small screens and cannot navigate to settings or another tenant', async ({ page }) => {
  await stub(page)
  await page.setViewportSize({ width: 375, height: 720 })
  await page.goto('/dashboards')
  await expect(page.getByRole('link', { name: 'Sign in' })).toBeInViewport({ ratio: 1 })
  for (const path of ['/settings', '/dashboards?tenant=other']) {
    await page.goto(path)
    await expect(page).toHaveURL(/\/login/)
  }
})

test('guests can inspect all five Respond sections without editing or sending notifications', async ({ page }) => {
  const state = await stub(page)
  const now = new Date().toISOString()
  const monitor = { id: 'checkout', name: 'Checkout errors', type: 'log', state: 'ok', enabled: true,
    tags: [], created_at: now, group_by: [], group_states: {}, query_config: { search: 'timeout' },
    comparator: 'above', critical: 1, eval_window_secs: 300 }
  const rule = { id: 'cpu', name: 'CPU anomaly', source: 'prometheus', pattern: '^cpu$', enabled: true,
    state: 'ok', created_at: now, sensitivity: 3, alpha: .3, split_labels: [], notification_channel_ids: [] }
  const slo = { id: 'checkout', name: 'Checkout availability', enabled: true, slo_type: 'trace',
    indicator_type: 'availability', service_name: 'checkout', window_type: 'rolling_30d', target_percentage: 99.9,
    total_filters: [], error_filters: [], state: 'ok', error_budget_remaining: 100, error_count: 0, total_count: 20,
    created_at: now, updated_at: now, maintenance_supported: true, maintenance_windows: [] }
  const notebook = { id: 'shared', name: 'Checkout incident', status: 'open', visibility: 'tenant',
    incident_start: now, incident_end: '', tags: [], updated_at: now, owner_name: 'operator' }
  const data: Record<string, unknown> = {
    monitors: { monitors: [monitor] }, 'monitors/checkout': { monitor, events: [] },
    'monitors/checkout/preview': { current_value: null, timeseries: [] },
    'anomaly-rules': { rules: [rule] }, 'anomaly-rules/cpu': { rule, events: [] }, 'anomaly-events': { events: [] },
    slos: { slos: [slo] }, 'slos/checkout': { slo, events: [] },
    notebooks: { notebooks: [notebook] },
    'notebooks/shared': { ...notebook, cells: [
      { id: 'note', cell_type: 'note', title: 'Resolution', author_name: 'operator', body: 'Incident resolved', query_config: {}, display_config: {}, time: { mode: 'inherit' } },
      { id: 'logs', cell_type: 'logs', title: 'Errors', query_config: { search: 'timeout' }, display_config: {},
        time: { mode: 'absolute', from: '2026-01-01T00:00:00Z', to: '2026-01-31T00:00:00Z' } },
    ] },
    deploys: { deploys: [{ id: 'v1', service_name: 'checkout', version: 'release-123', deployed_at: now }] },
  }
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname.slice('/api/v1/'.length)
    if (path === 'query/execute') {
      const query = route.request().postDataJSON()
      const { from, to } = query.time_range
      if (query.operation === 'timeseries' || query.operation === 'search') {
        expect(Date.parse(to) - Date.parse(from)).toBe(604800000)
        if (query.operation === 'timeseries') expect(query.options.interval).toBe('15m')
        if (query.operation === 'search') expect(to).toBe('2026-01-31T00:00:00.000Z')
        return route.fulfill({ contentType: 'application/json', body: queryReply(route, { rows: [], buckets: [] }) })
      }
    }
    if (!(path in data)) return route.fallback()
    expect(route.request().method()).toBe('GET')
    state.calls.push(path)
    return route.fulfill({ json: data[path] })
  })
  await page.goto('/alerts')
  const sidebar = page.getByRole('complementary', { name: 'Primary navigation' })
  await expect(sidebar.getByRole('heading', { name: 'Respond' })).toBeVisible()
  for (const section of ['Alerts', 'Anomaly', 'SLOs', 'Notebooks', 'Deploys']) {
    await expect(sidebar.getByRole('link', { name: section, exact: true })).toBeVisible()
  }
  const main = page.getByRole('main')
  for (const [path, text] of [
    ['/alerts', monitor.name], ['/alerts/checkout', monitor.name],
    ['/anomaly?tab=monitors', rule.name], ['/anomaly/rules/cpu', rule.name],
    ['/slos', slo.name], ['/slos/checkout', slo.name],
    ['/notebooks', notebook.name], ['/notebooks/shared', 'Incident resolved'], ['/deploys', 'release-123'],
  ]) {
    await page.goto(path)
    await expect(main).toContainText(text)
    if (path === '/notebooks/shared') {
      await expect(main.getByRole('textbox', { name: 'Logs search' })).not.toBeEditable()
      await expect(main).toContainText('The saved time range is unchanged.')
      await expect(main).toContainText('No logs match this search')
    }
    if (path === '/slos/checkout') {
      await expect(main).toContainText('Charts show the last 7d due to the query limit. Status and error budget cover 30d.')
    }
    await expect(main.getByRole('button', { name: /^(Edit|Mute|Unmute|Delete|Investigate|Send alert|Mark resolved|Add exclusion)|New (SLO|notebook)|Record Deploy/i })).toHaveCount(0)
    await expect(main.getByRole('link', { name: /New alert|Create detector|Edit|Routing/ })).toHaveCount(0)
  }
  expect(state.calls).toContain('monitors/checkout/preview')
  expect(state.calls).not.toContain('monitors/preview')
  expect(state.calls).not.toContain('channels')
  for (const path of ['/alerts/new', '/alerts/checkout/edit', '/anomaly/add']) {
    await page.goto(path)
    await expect(page).toHaveURL(/\/login/)
  }
})
