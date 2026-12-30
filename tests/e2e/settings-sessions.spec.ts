import { test, expect, type Page } from '@playwright/test'

async function stubSettingsApi(page: Page, role: 'admin' | 'read' | 'write', denySessions = false) {
  const state = {
    sessionRequests: 0, policyRequests: 0, activityRequests: 0, expired: false,
    idleSeconds: 7200, remainingSeconds: 7200, rejectPolicySave: false,
    savedTimeouts: [] as number[],
  }
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname
    let body: unknown = {
      keys: [], groups: [], users: [], links: [], channels: [], skills: [],
      values: [], providers: [], mappings: [], sessions: [],
    }
    if (path === '/api/v1/auth/me' || path === '/api/v1/auth/activity') {
      if (path.endsWith('/activity')) state.activityRequests++
      if (state.expired) {
        await route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"Session expired"}' })
        return
      }
      body = { user: { id: 'test-user', username: 'tester', role }, session: {
        idle_timeout_seconds: state.idleSeconds, idle_remaining_seconds: state.remainingSeconds, activity_interval_seconds: 300,
      } }
    }
    if (path === '/api/v1/settings/session-policy') {
      state.policyRequests++
      if (route.request().method() === 'PUT') {
        if (state.rejectPolicySave) {
          await route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"Denied"}' })
          return
        }
        state.idleSeconds = route.request().postDataJSON().idle_timeout_seconds
        state.remainingSeconds = state.idleSeconds
        state.savedTimeouts.push(state.idleSeconds)
      }
      body = { idle_timeout_seconds: state.idleSeconds, absolute_timeout_seconds: 86400, min_idle_timeout_seconds: 60, default_idle_timeout_seconds: 7200 }
    }
    if (path === '/api/v1/tenants') {
      body = { tenants: [{ id: 'default', name: 'default', enabled: true }] }
    }
    if (path === '/api/v1/auth/admin/sessions') {
      state.sessionRequests++
      if (denySessions) {
        await route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: 'Admin access required' }) })
        return
      }
    }
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) })
  })
  return state
}

async function openSettings(page: Page, hash: string) {
  // License loading happens after the mount-time session load decision.
  const mounted = page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/license')
  await page.goto(`/settings${hash}`)
  await mounted
}

test('admins can save the global Explore default and retry rejected changes', async ({ page }, testInfo) => {
  await stubSettingsApi(page, 'admin')
  let saved = 'apm'
  let reject = true
  let rum = false
  await page.route('**/api/v1/features', route => route.fulfill({ json: { explore_default: saved, rum } }))
  await page.route('**/api/v1/settings/explore-default', route => {
    expect(route.request().method()).toBe('PUT')
    if (reject) return route.fulfill({ status: 500, json: { error: 'Failed to save' } })
    saved = route.request().postDataJSON().value
    return route.fulfill({ json: { explore_default: saved } })
  })
  await openSettings(page, '#general')
  const picker = page.getByRole('combobox', { name: 'Global Explore default' })
  const save = page.getByRole('button', { name: 'Save default', exact: true })
  await expect(picker.locator('option')).toHaveText(['APM', 'Logs'])
  await expect(save).toBeDisabled()
  await picker.selectOption('logs')
  await save.click()
  await expect(page.locator('#panel-general [role=alert]')).toBeVisible()
  expect(saved).toBe('apm')
  reject = false
  await save.click()
  await expect(page.locator('#panel-general [role=status]')).toHaveText('Saved')
  expect(saved).toBe('logs')
  await expect(save).toBeDisabled()
  rum = true
  await page.reload()
  await expect(picker).toHaveValue('logs')
  await expect(picker.locator('option')).toHaveText(['APM', 'Logs', 'RUM'])
  await page.locator('#panel-general .set-card').first().screenshot({ path: testInfo.outputPath('global-default.png') })
})

test('General reuses feature flags and defers other settings until their tab opens', async ({ page }) => {
  const calls: string[] = []
  page.on('request', request => calls.push(new URL(request.url()).pathname))
  await stubSettingsApi(page, 'admin')
  await page.route('**/api/v1/features', route => route.fulfill({
    json: { export_max_rows: 4500, rum: false, deploy_markers: true },
  }))
  await openSettings(page, '#general')
  await expect(page.locator('#panel-general input[type=number]')).toHaveValue('4500')
  const count = (path: string) => calls.filter(url => url === '/api/v1/' + path).length
  for (const path of ['users', 'groups', 'channels', 'api-keys', 'monitors', 'settings/password-policy']) {
    expect(count(path), path).toBe(0)
  }
  await page.getByRole('link', { name: 'Users', exact: true }).click()
  await expect(page.getByText('No users yet', { exact: true })).toBeVisible()
  await page.goBack()
  await expect(page.locator('#panel-general')).toBeVisible()
  await page.goForward()
  await expect(page.locator('#panel-users')).toBeVisible()
  for (const path of ['features', 'users', 'groups', 'settings/password-policy']) {
    expect(count(path), path).toBe(1)
  }
})

test('Tenants loads retention and drop counts together after a plain list', async ({ page }) => {
  await stubSettingsApi(page, 'admin')
  const calls: string[] = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (request.method() === 'GET' && url.pathname.startsWith('/api/v1/tenants')) calls.push(url.pathname + url.search)
  })
  await page.route('**/api/v1/tenants?include_details=true', route => route.fulfill({ json: { tenants: [{
    id: 'default', name: 'default', enabled: true,
    signals: { logs: false, apm: true, metrics: true, rum: true, profiles: true },
    dropped: { logs: 43 }, retention: { logs_days: 17, traces_days: null, metrics_days: null },
  }] } }))
  await openSettings(page, '#groups')
  expect(calls.every(path => path === '/api/v1/tenants')).toBe(true)
  await page.getByRole('link', { name: 'Tenants', exact: true }).click()
  await expect(page.locator('.signal-dropped')).toHaveText('43 dropped (24h)')
  await expect(page.locator('#panel-tenants')).toContainText('logs: 17d')
  await page.locator('#panel-tenants').getByRole('button', { name: 'Retention', exact: true }).click()
  const drawer = page.getByRole('dialog', { name: 'Retention policy' })
  const logs = drawer.getByRole('spinbutton').first()
  await expect(logs).toHaveValue('17')
  await page.route('**/api/v1/tenants/default/retention', route => {
    expect(route.request().method()).toBe('PUT')
    return route.fulfill({ json: route.request().postDataJSON() })
  })
  await logs.fill('8')
  await drawer.getByRole('button', { name: /Save/ }).click()
  await expect(page.locator('#panel-tenants')).toContainText('logs: 8d')
  expect(calls.filter(path => path !== '/api/v1/tenants')).toEqual(['/api/v1/tenants?include_details=true'])
})

test('tenant rule badges open cleanup details and keep results out of the directory', async ({ page }) => {
  await stubSettingsApi(page, 'admin')
  const time = Date.parse('2026-12-30T09:30:00Z') / 1000
  const run = { finished_at: time, success: true, dry_run: false, events_deleted: 42 }
  const tenant = (name: string, last_run?: object) => ({
    id: name, name, retention: { last_run, rule_count: name === 'reports' ? 2 : 1 }, enabled: true, dropped: {},
    signals: { logs: true, apm: true, metrics: true, profiles: true, rum: true },
  })
  let refresh = false
  await page.route('**/api/v1/tenants?include_details=true', route => route.fulfill({ json: { tenants: [
    tenant('shop', { ...run, events_deleted: refresh ? 0 : 42 }),
    tenant('reports', { ...run, success: false, events_deleted: null }),
    tenant('sandbox', { ...run, dry_run: true, events_deleted: 0 }),
    { ...tenant('new-tenant'), id: 'bb5a9f3a-13a9-4bb4-ad04-4e7fb5d32cc2' },
  ] } }))
  await page.route('**/api/v1/tenants/*/retention-rules', route => route.fulfill({ json: {
    rules: [{ signal: 'logs', field: 'service_name', op: 'eq', value: 'gateway', retain_days: 1 }],
    keep_only: [], enabled: true, dry_run: false, limits: { logs: 30, traces: 30, metrics: 30 },
  } }))
  await openSettings(page, '#tenants')
  const panel = page.locator('#panel-tenants')
  const row = (name: string) => panel.locator('.grid-row').filter({ hasText: name })
  const badge = (name: string) => row(name).getByRole('button', { name: /^\d+ rules?$/i })
  const drawer = page.getByRole('dialog', { name: 'Retention policy' })
  const close = async () => {
    await drawer.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(drawer).toBeHidden()
  }
  await expect(badge('shop')).toHaveText(/1 rule/i)
  await expect(badge('shop')).toHaveAccessibleDescription(/Succeeded/)
  await expect(badge('shop')).toHaveClass(/success/)
  await expect(badge('reports')).toHaveText(/2 rules/i)
  await expect(badge('reports')).toHaveClass(/failed/)
  await expect(badge('sandbox')).not.toHaveClass(/success|failed/)
  await expect(badge('new-tenant')).not.toHaveClass(/success|failed/)
  await expect(panel.locator('.tenant-grid')).not.toContainText(/Succeeded|Failed|Dry run|events deleted|count unavailable/)
  await expect(panel.locator('.tenant-grid time')).toHaveCount(0)
  await badge('shop').press('Enter')
  await expect(drawer.getByRole('button', { name: 'Selective rules' })).toHaveAttribute('aria-pressed', 'true')
  await expect(drawer.getByRole('textbox')).toHaveValue('service_name="gateway"')
  await expect(drawer).toContainText('Succeeded')
  await expect(drawer).toContainText('≈42 events deleted')
  await expect(drawer.locator('time')).toHaveAttribute('datetime', new Date(time * 1000).toISOString())
  await close()
  await badge('reports').click()
  await expect(drawer).toContainText('Failed')
  await expect(drawer).toContainText('Deletion count unavailable')
  await close()
  await badge('sandbox').click()
  await expect(drawer).toContainText('Dry run')
  await expect(drawer).toContainText('No data deleted')
  await close()
  await badge('new-tenant').click()
  await expect(drawer).toContainText('No cleanup result available')
  await close()
  const identity = row('new-tenant').locator('.tenant-identity')
  await expect(identity).toBeVisible()
  expect(await identity.evaluate(cell => cell.scrollWidth <= cell.clientWidth)).toBe(true)
  refresh = true
  await panel.getByRole('button', { name: 'Refresh', exact: true }).click()
  await page.setViewportSize({ width: 390, height: 750 })
  await expect(identity).toBeVisible()
  expect(await identity.evaluate(cell => cell.scrollWidth <= cell.clientWidth)).toBe(true)
  await badge('shop').click()
  await expect(drawer.getByText('Last cleanup', { exact: true })).toBeVisible()
  await expect(drawer.getByText('0 events deleted')).toBeVisible()
  await expect(drawer.locator('time')).toBeVisible()
})

test('Selective rules review, save and clear a tenant policy separately from defaults', async ({ page }) => {
  await stubSettingsApi(page, 'admin')
  let rules: unknown[] = []
  let writes = 0
  const policy = { enabled: true, dry_run: false, limits: { logs: 365, traces: 30, metrics: 90 } }
  await page.route('**/api/v1/tenants?include_details=true', route => route.fulfill({ json: { tenants: [{
    id: 'shop-id', name: 'shop', enabled: true, retention: { rule_count: rules.length },
    signals: { logs: true, apm: true, metrics: true, rum: true, profiles: true },
  }] } }))
  await page.route('**/api/v1/tenants/shop-id/retention-rules', route => {
    if (route.request().method() === 'PUT') {
      writes++
      if (writes === 1) return route.fulfill({ status: 400, body: 'Invalid rule' })
      rules = route.request().postDataJSON().rules
    }
    return route.fulfill({ json: { ...policy, rules } })
  })
  await openSettings(page, '#tenants')
  const drawer = page.getByRole('dialog', { name: 'Retention policy' })
  const button = (name: string) => drawer.getByRole('button', { name, exact: true })
  const open = async () => {
    await page.locator('#panel-tenants').getByRole('button', { name: 'Retention', exact: true }).click()
    await button('Selective rules').click()
  }
  await open()
  const row = (name: string) => drawer.getByRole('group', { name, exact: true })
  const selectMode = (signal: string, name: string) => row(signal).getByRole('radio', { name, exact: true }).check()
  await expect(drawer.getByRole('radio', { name: 'Default', checked: true })).toHaveCount(3)
  await selectMode('Logs', 'Drop')
  await row('Logs').getByRole('textbox').fill('service_name!="payments" garbage')
  await button('Review changes').click()
  await expect(drawer.getByRole('alert')).toContainText('field comparisons')
  expect(writes).toBe(0)
  await row('Logs').getByRole('textbox').fill('service_name!="payments"')
  await row('Logs').getByLabel('After (days)').fill('90')
  await selectMode('APM', 'Drop')
  await row('APM').getByRole('textbox').fill('url~"/health"')
  await row('APM').getByLabel('After (days)').fill('31')
  await expect(row('APM').getByRole('alert')).toContainText('30 days')
  await row('APM').getByLabel('After (days)').fill('7')
  await selectMode('Metrics', 'Drop')
  await row('Metrics').getByRole('textbox').fill('metric_name=~"^node_.*"')
  await button('Review changes').click()
  await expect(drawer.getByRole('listitem')).toHaveCount(3)
  await expect(drawer).toContainText('permanently deletes')
  expect(writes).toBe(0)
  await button('Save rules').click()
  await expect(drawer.getByRole('alert')).toBeVisible()
  await expect(row('Logs').getByRole('textbox')).toHaveValue('service_name!="payments"')
  await button('Review changes').click()
  await button('Save rules').click()
  await expect(drawer).toBeHidden()
  expect(rules).toEqual([
    { signal: 'logs', field: 'service_name', op: 'neq', value: 'payments', retain_days: 90 },
    { signal: 'traces', field: 'url', op: 'contains', value: '/health', retain_days: 7 },
    { signal: 'metrics', field: 'metric_name', op: 'regex', value: '^node_.*', retain_days: 28 },
  ])
  await expect(page.locator('#panel-tenants')).toContainText('3 rules')
  await page.setViewportSize({ width: 390, height: 760 })
  await open()
  await expect(row('Metrics').getByRole('textbox')).toHaveValue('metric_name=~"^node_.*"')
  expect(await drawer.locator('form .body').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  for (const signal of ['Metrics', 'APM', 'Logs']) await selectMode(signal, 'Default')
  await button('Review changes').click()
  await expect(drawer).toContainText('Remove all rules?')
  await button('Save rules').click()
  await expect(drawer).toBeHidden()
  expect(rules).toEqual([])
})

test('Keep combines exceptions and makes all-ages deletion explicit', async ({ page }) => {
  await stubSettingsApi(page, 'admin')
  let saved: unknown[] = []
  await page.route('**/api/v1/tenants?include_details=true', route => route.fulfill({ json: { tenants: [{
    id: 'shop-id', name: 'shop', enabled: true, retention: { rule_count: saved.length },
    signals: { logs: true, apm: true, metrics: true, rum: true, profiles: true },
  }] } }))
  await page.route('**/api/v1/tenants/shop-id/retention-rules', route => {
    if (route.request().method() === 'PUT') saved = route.request().postDataJSON().keep_only
    return route.fulfill({ json: { rules: [], keep_only: saved, enabled: true, dry_run: false, limits: { logs: 365, traces: 365, metrics: 90 } } })
  })
  await openSettings(page, '#tenants')
  const drawer = page.getByRole('dialog', { name: 'Retention policy' })
  const button = (name: string) => drawer.getByRole('button', { name, exact: true })
  const open = async () => {
    await page.locator('#panel-tenants').getByRole('button', { name: 'Retention', exact: true }).click()
    await button('Selective rules').click()
  }
  await open()
  const logs = drawer.getByRole('group', { name: 'Logs', exact: true })
  await logs.getByRole('radio', { name: 'Keep' }).check()
  await drawer.getByRole('textbox').fill('service_name=payments level=ERROR')
  await button('+ Add alternative').click()
  await drawer.getByRole('textbox').last().fill('service_name=billing')
  await expect(drawer.getByLabel('After (days)')).toHaveValue('90')
  await button('Review changes').click()
  await expect(drawer).toContainText('Delete all other logs after 90 days')
  await expect(button('Save rules')).toBeEnabled()
  await button('Back to rules').click()
  await drawer.getByLabel('Delete everything else').selectOption({ label: 'At next cleanup · any age' })
  await button('Review changes').click()
  await expect(drawer).toContainText('regardless of age')
  await expect(button('Save rules')).toBeDisabled()
  expect(saved).toEqual([])
  await drawer.getByRole('checkbox').check()
  await button('Save rules').click()
  await expect(drawer).toBeHidden()
  expect(saved).toEqual([{ signal: 'logs', matches: [
    { field: 'service_name', op: 'eq', value: 'payments', and: [{ field: 'explore', key: 'level', op: 'eq', value: 'ERROR' }] },
    { field: 'service_name', op: 'eq', value: 'billing' },
  ], delete_others_after_days: 0 }])
  await page.setViewportSize({ width: 390, height: 760 })
  await open()
  await expect(drawer.getByRole('textbox').last()).toHaveValue('service_name="billing"')
  await expect(button('Review changes')).toBeDisabled()
  expect(await drawer.locator('form .body').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await logs.getByRole('radio', { name: 'Drop' }).check()
  await expect(logs.getByRole('radio', { name: 'Keep' })).not.toBeChecked()
  await expect(logs.getByLabel('Delete everything else')).toHaveCount(0)
  await logs.getByRole('textbox').fill('level=debug')
  await button('Review changes').click()
  await expect(drawer).toContainText('Replace existing rules with Drop rules')
  await expect(drawer).not.toContainText('billing')
  await expect(drawer.getByRole('checkbox')).toHaveCount(0)
  await button('Back to rules').click()
  await logs.getByRole('radio', { name: 'Keep' }).check()
  await expect(logs.getByRole('textbox').last()).toHaveValue('service_name="billing"')
  await expect(button('Review changes')).toBeDisabled()
  await logs.getByRole('radio', { name: 'Default' }).check()
  await button('Review changes').click()
  await button('Save rules').click()
  await expect(drawer).toBeHidden()
  expect(saved).toEqual([])
})

test('Retention discovers metadata for the edited tenant and accepts an unsampled key', async ({ page }) => {
  await stubSettingsApi(page, 'admin')
  let saved = { rules: [], keep_only: [] }
  await page.route('**/api/v1/tenants?include_details=true', route => route.fulfill({ json: { tenants: [{
    id: 'shop-id', name: 'shop', enabled: true, retention: {},
    signals: { logs: true, apm: true, metrics: true, rum: true, profiles: true },
  }] } }))
  await page.route('**/api/v1/tenants/shop-id/retention-rules', route => {
    if (route.request().method() === 'PUT') saved = route.request().postDataJSON()
    return route.fulfill({ json: { ...saved, enabled: true, dry_run: false, limits: { logs: 365, traces: 365, metrics: 90 } } })
  })
  await page.route('**/api/v1/tenants/shop-id/retention-metadata?*', route => {
    const params = new URL(route.request().url()).searchParams
    if (params.get('signal') === 'traces') return route.fulfill({ json: ['http.route'] })
    expect(params.get('signal')).toBe('logs')
    if (params.get('field') === 'service_name') {
      return route.fulfill({ json: params.get('prefix') === 'pay' ? ['payments'] : ['checkout api'] })
    }
    if (params.has('key')) {
      expect(params.get('key')).toBe('kubernetes.deployment')
      return route.fulfill({ json: ['gateway', 'payments'] })
    }
    return route.fulfill({ json: ['kubernetes.deployment', 'k8s.namespace.name'] })
  })
  await openSettings(page, '#tenants')
  const drawer = page.getByRole('dialog', { name: 'Retention policy' })
  const click = (name: string) => drawer.getByRole('button', { name, exact: true }).click()
  await page.locator('#panel-tenants').getByRole('button', { name: 'Retention', exact: true }).click()
  await click('Selective rules')
  const logs = drawer.getByRole('group', { name: 'Logs', exact: true })
  await logs.getByRole('radio', { name: 'Keep' }).check()
  const search = logs.getByRole('textbox')
  await search.fill('serv')
  await logs.getByRole('option', { name: 'service_name', exact: true }).click()
  await logs.getByRole('option', { name: 'service_name=', exact: true }).click()
  await expect(logs.getByRole('option', { name: 'checkout api' })).toBeVisible()
  await search.pressSequentially('pay')
  await logs.getByRole('option', { name: 'payments', exact: true }).click()
  await expect(search).toHaveValue('service_name="payments" ')
  await search.fill('deployment')
  await logs.getByRole('option', { name: 'kubernetes.deployment', exact: true }).click()
  await logs.getByRole('option', { name: 'kubernetes.deployment=', exact: true }).click()
  await expect(logs.getByRole('option', { name: 'payments' })).toBeVisible()
  await search.press('ArrowDown')
  await search.press('Enter')
  await expect(search).toHaveValue('kubernetes.deployment="payments" ')
  await search.pressSequentially('service_name=')
  await logs.getByRole('option', { name: 'checkout api' }).click()
  const apm = drawer.getByRole('group', { name: 'APM', exact: true })
  await apm.getByRole('radio', { name: 'Drop' }).check()
  await apm.getByRole('textbox').fill('http.r')
  await expect(apm.getByRole('option', { name: 'http.route' })).toBeVisible()
  await apm.getByRole('textbox').fill('k8s.deployment.name=~"^gateway-" duration_ns>=1000')
  await click('Review changes')
  await expect(drawer).toContainText('kubernetes.deployment="payments" service_name="checkout api"')
  await expect(drawer).toContainText('k8s.deployment.name=~"^gateway-"')
  await expect(drawer).toContainText('Metadata key not seen')
  await click('Save rules')
  await expect(drawer).toBeHidden()
  expect(saved).toEqual({
    rules: [{ signal: 'traces', field: 'metadata', key: 'k8s.deployment.name', op: 'regex', value: '^gateway-', retain_days: 28,
      and: [{ field: 'explore', key: 'duration_ns', op: 'gte', value: '1000' }] }],
    keep_only: [{ signal: 'logs', matches: [{ field: 'metadata', key: 'kubernetes.deployment', op: 'eq', value: 'payments',
      and: [{ field: 'service_name', op: 'eq', value: 'checkout api' }] }], delete_others_after_days: 90 }],
  })
})

test('an existing mixed policy requires an explicit choice for the affected signal', async ({ page }) => {
  await stubSettingsApi(page, 'admin')
  const rules = [{ signal: 'logs', field: 'service_name', op: 'eq', value: 'gateway', retain_days: 7 }]
  const keep_only = [{ signal: 'logs', matches: [{ field: 'service_name', op: 'eq', value: 'payments' }], delete_others_after_days: 90 }]
  let saved: unknown
  await page.route('**/api/v1/tenants?include_details=true', route => route.fulfill({ json: { tenants: [{
    id: 'shop-id', name: 'shop', enabled: true, retention: { rule_count: 2 },
    signals: { logs: true, apm: true, metrics: true, rum: true, profiles: true },
  }] } }))
  await page.route('**/api/v1/tenants/shop-id/retention-rules', route => {
    if (route.request().method() === 'PUT') saved = route.request().postDataJSON()
    return route.fulfill({ json: { rules, keep_only, enabled: true, dry_run: false, limits: { logs: 365, traces: 365, metrics: 90 } } })
  })
  await openSettings(page, '#tenants')
  await page.locator('#panel-tenants').getByRole('button', { name: 'Retention', exact: true }).click()
  const drawer = page.getByRole('dialog', { name: 'Retention policy' })
  await drawer.getByRole('button', { name: 'Selective rules' }).click()
  const logs = drawer.getByRole('group', { name: 'Logs', exact: true })
  await expect(logs).toContainText('both Keep and Drop')
  await expect(logs).toContainText('payments')
  await expect(logs).toContainText('gateway')
  const review = drawer.getByRole('button', { name: 'Review changes' })
  await expect(review).toBeDisabled()
  await logs.getByRole('radio', { name: 'Drop' }).check()
  await expect(logs.getByRole('textbox')).toHaveValue('service_name="gateway"')
  await expect(drawer).toContainText('Each day is 24 hours from the event time')
  await logs.getByLabel('After (days)').fill('1')
  await review.click()
  await expect(drawer).toContainText('Drop matches after 24 hours')
  await expect(drawer).not.toContainText('payments')
  expect(saved).toBeUndefined()
  await drawer.getByRole('button', { name: 'Save rules' }).click()
  await expect(drawer).toBeHidden()
  expect(saved).toEqual({ rules: [{ ...rules[0], retain_days: 1 }], keep_only: [] })
})

test('older servers request signal details only for disabled or missing flags', async ({ page }) => {
  await stubSettingsApi(page, 'admin')
  const signals = { logs: true, apm: true, metrics: true, rum: true, profiles: true }
  const tenants = [
    { id: 'default', name: 'default', enabled: true, signals },
    { id: 'limited', name: 'limited', enabled: true, signals: { ...signals, logs: false } },
    { id: 'legacy', name: 'legacy', enabled: true },
  ]
  const reads: string[] = []
  await page.route('**/api/v1/tenants?include_details=true', route => route.fulfill({ json: { tenants } }))
  await page.route('**/api/v1/tenants/*/signals', route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-2)!
    reads.push(id)
    return route.fulfill({ json: { signals: { ...signals, logs: false }, dropped: { logs: 4 } } })
  })
  await openSettings(page, '#tenants')
  await expect(page.locator('.signal-dropped')).toHaveText(['4 dropped (24h)', '4 dropped (24h)'])
  expect(reads.sort()).toEqual(['legacy', 'limited'])
})

for (const hash of ['', '#general', '#users', '#not-a-settings-tab']) {
  test(`admin session loading does not depend on the URL hash: ${hash || 'none'}`, async ({ page }) => {
    const state = await stubSettingsApi(page, 'admin')
    await openSettings(page, hash)
    await expect.poll(() => state.sessionRequests).toBe(1)

    await page.getByRole('link', { name: 'Users', exact: true }).click()
    const inventory = page.locator('.session-inventory-card')
    await expect(inventory.getByText('No active sessions.', { exact: true })).toBeVisible()
    expect(state.sessionRequests).toBe(1)

    await inventory.getByRole('button', { name: 'Refresh', exact: true }).click()
    await expect.poll(() => state.sessionRequests).toBe(2)
  })
}

for (const role of ['read', 'write'] as const) {
  test(`${role} users cannot request the admin session inventory through a hash`, async ({ page }) => {
    const state = await stubSettingsApi(page, role)
    for (const hash of ['#users', '#general']) {
      await page.goto(`/settings${hash}`)
      await expect(page).toHaveURL(url => url.pathname === '/' && url.hash === '')
      await expect(page.getByRole('textbox', { name: 'Search traces and logs' })).toBeVisible()
      await expect(page.locator('.session-inventory-card')).toHaveCount(0)
      expect(state.sessionRequests).toBe(0)
      expect(state.policyRequests).toBe(0)
    }
  })
}

test('admin idle timeout defaults to two hours and saves minutes as seconds', async ({ page }, testInfo) => {
  const state = await stubSettingsApi(page, 'admin')
  await openSettings(page, '#users')
  const card = page.locator('.session-timeout-card')
  await expect(card).toHaveCount(1)
  await expect(page.getByRole('heading', { name: 'Idle logout', exact: true })).toHaveCount(1)
  await expect(page.locator('#idle-timeout-minutes')).toHaveCount(1)
  const input = card.getByLabel('Idle timeout in minutes')
  await expect(input).toHaveValue('120')
  const save = card.getByRole('button', { name: 'Save idle timeout' })
  await expect(save).toBeDisabled()
  for (const invalid of ['0', '1441', '1.5', '']) {
    await input.fill(invalid)
    await expect(save).toBeDisabled()
  }
  await input.fill('90')
  await save.click()
  await expect(card.getByRole('status')).toHaveText('Idle timeout saved.')
  expect(state.savedTimeouts).toEqual([5400])
  await expect(save).toBeDisabled()
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await card.screenshot({ path: testInfo.outputPath(`idle-timeout-${width}.png`) })
    expect(await card.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  }
})

test('rejected idle timeout changes keep the draft and show the error', async ({ page }) => {
  const state = await stubSettingsApi(page, 'admin')
  state.rejectPolicySave = true
  await openSettings(page, '#users')
  const card = page.locator('.session-timeout-card')
  await card.getByLabel('Idle timeout in minutes').fill('30')
  await card.getByRole('button', { name: 'Save idle timeout' }).click()
  await expect(card.getByRole('alert')).toContainText('permission')
  await expect(card.getByLabel('Idle timeout in minutes')).toHaveValue('30')
  expect(state.savedTimeouts).toEqual([])
})

test('an idle page returns to login at the server deadline without activity renewals', async ({ page }) => {
  await page.clock.install()
  const state = await stubSettingsApi(page, 'admin')
  await openSettings(page, '#users')
  await expect(page.getByLabel('Idle timeout in minutes')).toHaveValue('120')
  state.expired = true
  await page.clock.fastForward('02:00:01')
  await expect(page).toHaveURL(/\/login\?.*expired=1/)
  expect(state.activityRequests).toBe(0)
})

test('activity renews through POST while another tab can keep the shared session alive', async ({ page }) => {
  await page.clock.install()
  const state = await stubSettingsApi(page, 'admin')
  state.remainingSeconds = 60
  await openSettings(page, '#users')
  await expect(page.getByLabel('Idle timeout in minutes')).toHaveValue('120')
  // Simulate a cookie renewed by another tab. The deadline check is read-only.
  state.remainingSeconds = 7200
  await page.clock.fastForward('01:01')
  await expect(page).toHaveURL(/\/settings#users$/)
  expect(state.activityRequests).toBe(0)
  const activityResponse = page.waitForResponse(response => response.url().endsWith('/api/v1/auth/activity'))
  await page.getByLabel('Idle timeout in minutes').click()
  await (await activityResponse).finished()
  await page.clock.runFor(100)
  await expect.poll(() => state.activityRequests).toBe(1)
  state.expired = true
  await page.clock.fastForward('02:00:01')
  await expect(page).toHaveURL(/\/login\?.*expired=1/)
})

test('server denial is shown without rendering session data', async ({ page }) => {
  const state = await stubSettingsApi(page, 'admin', true)
  await openSettings(page, '#users')
  const inventory = page.locator('.session-inventory-card')
  await expect(inventory.locator('.error-row')).toContainText('You do not have permission to perform this action.')
  await expect(inventory.locator('.session-grid')).toHaveCount(0)
  expect(state.sessionRequests).toBe(1)
})

for (const width of [1280, 390]) {
  test(`empty alert channel icon stays beside its text at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 })
    await stubSettingsApi(page, 'admin')
    await openSettings(page, '#alerting')
    const empty = page.locator('#panel-alerting .empty-state-block')
    await expect(empty).toContainText('No alert channels yet')
    await empty.screenshot({ path: testInfo.outputPath('empty-alert-channel.png'), animations: 'disabled' })
    const icon = await empty.locator('.empty-state-block-icon').boundingBox()
    const copy = await empty.locator('.empty-state-block-copy').boundingBox()
    expect(icon).not.toBeNull()
    expect(copy).not.toBeNull()
    expect(icon!.x + icon!.width).toBeLessThan(copy!.x)
    expect(Math.abs(icon!.y + icon!.height / 2 - copy!.y - copy!.height / 2)).toBeLessThan(2)
    const box = await empty.boundingBox()
    const noticeCenter = (icon!.x + copy!.x + copy!.width) / 2
    expect(Math.abs(noticeCenter - box!.x - box!.width / 2)).toBeLessThan(2)
    expect(await empty.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  })
}
