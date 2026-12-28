import { test, expect, type Page } from '@playwright/test'

test.beforeEach(({ page }) => {
  page.on('pageerror', error => { throw error })
})

async function stubUsers(page: Page, count = 86, { failGroups = false, legacy = false } = {}) {
  const state = {
    users: Array.from({ length: count }, (_, i) => ({
      id: String(i), username: i === 0 ? 'admin@example.com' : `demo-user-${String(i).padStart(3, '0')}`,
      display_name: i === 85 ? 'Alex Chen' : `Demo Person ${i}`, enabled: i % 2 === 0,
      tenant_id: 'default', created_at: '2026-09-13T12:00:00Z',
    })),
    failGroups,
    passwordPolicy: {
      min_length: 12, require_uppercase: false, require_lowercase: false, require_digit: false, require_symbol: false,
    },
    rejectPolicy: false,
  }
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname
    const method = route.request().method()
    let body: unknown = { keys: [], groups: [], users: [], links: [], channels: [], skills: [], values: [], providers: [], mappings: [], sessions: [], routes: [] }
    if (path === '/api/v1/auth/me') body = { user: { id: '0', username: 'admin@example.com', role: 'admin' } }
    if (path === '/api/v1/tenants') body = { tenants: [{ id: 'default', name: 'default', enabled: true }] }
    if (path === '/api/v1/settings/password-policy') {
      if (method === 'PUT') {
        if (state.rejectPolicy) return route.fulfill({ status: 403 })
        state.passwordPolicy = route.request().postDataJSON()
      }
      body = { policy: state.passwordPolicy, min_length_floor: 12, min_length_ceiling: 256, max_bytes: 1024 }
    }
    if (path === '/api/v1/users') {
      const withGroups = !legacy && new URL(route.request().url()).searchParams.get('include_groups') === 'true'
      body = { users: withGroups ? state.users.map(u => ({
        ...u, group_ids: u.id === '2' ? [] : [u.id === '0' ? 'admins' : Number(u.id) % 2 === 0 ? 'writers' : 'viewers'],
      })) : state.users }
    }
    if (path === '/api/v1/groups') body = { groups: [
      { id: 'admins', name: 'Administrators', permissions: ['admin'] },
      { id: 'writers', name: 'Developers', permissions: ['write'] },
      { id: 'viewers', name: 'Viewers', permissions: ['read'] },
    ].map(group => ({ ...group, scopes: ['all'], tenant_ids: ['default'], description: '', system: true, created_at: '' })) }
    const membership = path.match(/^\/api\/v1\/users\/(\d+)\/groups$/)
    if (membership) {
      if (state.failGroups) {
        await route.fulfill({ status: 503, body: 'Group lookup unavailable' })
        return
      }
      body = { group_ids: [membership[1] === '0' ? 'admins' : Number(membership[1]) % 2 === 0 ? 'writers' : 'viewers'] }
    }
    const deletion = path.match(/^\/api\/v1\/users\/(\d+)$/)
    if (deletion && method === 'DELETE') {
      state.users = state.users.filter(user => user.id !== deletion[1])
      body = {}
    }
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) })
  })
  await page.goto('/settings#users')
  await expect(page.getByText('Loading users…', { exact: true })).toHaveCount(0)
  if (count) await expect(page.locator('#user-directory-table tbody tr')).toHaveCount(Math.min(count, 25))
  return state
}

test('one directory request covers memberships, pagination and group search', async ({ page }) => {
  const calls: string[] = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname.startsWith('/api/v1/users')) calls.push(url.pathname + url.search)
  })
  await stubUsers(page, 86)
  const table = page.locator('#user-directory-table')
  await expect(table.locator('tbody tr').nth(2)).toContainText('None')
  await page.getByRole('button', { name: 'Next page of users' }).click()
  await expect(table).toContainText('demo-user-025')
  await page.getByRole('searchbox', { name: 'Search users' }).fill('Viewers demo-user-085')
  await expect(table).toContainText('Alex Chen')
  expect(calls).toEqual(['/api/v1/users?include_groups=true'])
})

test('older servers load visible memberships once and search groups across all pages', async ({ page }) => {
  const lookups: string[] = []
  page.on('request', request => {
    const match = new URL(request.url()).pathname.match(/^\/api\/v1\/users\/(\d+)\/groups$/)
    if (match) lookups.push(match[1]!)
  })
  await stubUsers(page, 86, { legacy: true })
  expect(lookups).toHaveLength(25)
  await page.getByRole('button', { name: 'Next page of users' }).click()
  await expect(page.locator('#user-directory-table')).toContainText('demo-user-025')
  expect(lookups).toHaveLength(50)
  await page.getByRole('button', { name: 'Previous page of users' }).click()
  await expect(page.locator('#user-directory-table')).toContainText('admin@example.com')
  expect(lookups).toHaveLength(50)
  await page.getByRole('searchbox', { name: 'Search users' }).fill('Viewers demo-user-085')
  await expect(page.locator('#user-directory-table')).toContainText('Alex Chen')
  expect(lookups).toHaveLength(86)
  expect(new Set(lookups).size).toBe(86)
})

test('paginates all users and searches beyond the current page', async ({ page }) => {
  await stubUsers(page)
  const rows = page.locator('#user-directory-table tbody tr')
  const footer = page.locator('.user-directory-footer')
  await expect(footer).toContainText('1–25 of 86 users')
  await expect(page.getByRole('button', { name: 'Previous page of users' })).toBeDisabled()
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Next page of users' }).click()
  await expect(rows).toHaveCount(11)
  await expect(footer).toContainText('76–86 of 86 users')
  await expect(page.getByRole('button', { name: 'Next page of users' })).toBeDisabled()
  const search = page.getByRole('searchbox', { name: 'Search users' })
  await search.fill('ALEX CHEN')
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('demo-user-085')
  await expect(footer).toContainText('Page 1 of 1')
  await search.fill('admin@EXAMPLE.com')
  await expect(rows).toContainText('admin@example.com')
  await search.fill('does-not-exist')
  await expect(page.getByText('No matching users', { exact: true })).toBeVisible()
  await expect(footer).toContainText('0–0 of 0 users')
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await page.getByLabel('Rows per page').selectOption('50')
  await expect(rows).toHaveCount(50)
  await page.getByRole('button', { name: 'Next page of users' }).click()
  await expect(rows).toHaveCount(36)
  await page.getByLabel('Rows per page').selectOption('100')
  await expect(rows).toHaveCount(86)
  await expect(footer).toContainText('Page 1 of 1')
})

test('combines group search, role, and status filters', async ({ page }) => {
  await stubUsers(page)
  await page.getByLabel('Role', { exact: true }).selectOption('viewer')
  await page.getByLabel('Status', { exact: true }).selectOption('disabled')
  await page.getByRole('searchbox', { name: 'Search users' }).fill('Viewers demo-user')
  await expect(page.locator('.user-directory-footer')).toContainText('1–25 of 43 users')
  await page.getByLabel('Status', { exact: true }).selectOption('enabled')
  await expect(page.getByText('No matching users', { exact: true })).toBeVisible()
})

test('deleting the only row on the last page returns to a valid page', async ({ page }) => {
  await stubUsers(page, 26)
  await page.getByRole('button', { name: 'Next page of users' }).click()
  const rows = page.locator('#user-directory-table tbody tr')
  await expect(rows).toHaveCount(1)
  await rows.getByRole('button', { name: 'Delete', exact: true }).click()
  await page.locator('.delete-modal').getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(rows).toHaveCount(25)
  await expect(page.locator('.user-directory-footer')).toContainText('Page 1 of 1')
})

test('failed group loading is visible and can be retried', async ({ page }) => {
  const state = await stubUsers(page, 2, { failGroups: true, legacy: true })
  await expect(page.getByText('Some user groups could not be loaded.', { exact: false })).toBeVisible()
  await expect(page.locator('#user-directory-table tbody tr').first()).toContainText('Unavailable')
  state.failGroups = false
  await page.getByRole('button', { name: 'Retry user group loading', exact: true }).click()
  await expect(page.getByText('Some user groups could not be loaded.', { exact: false })).toHaveCount(0)
  await expect(page.locator('#user-directory-table tbody tr').first()).toContainText('Admin')
})

test('self password change asks for the current password and shows rejections', async ({ page }) => {
  await stubUsers(page, 2)
  const bodies: Record<string, unknown>[] = []
  await page.route('**/api/v1/users/*/password', async route => {
    const body = route.request().postDataJSON()
    bodies.push(body)
    await route.fulfill(body.current_password === 'wrong'
      ? { status: 403, body: 'current password is incorrect' }
      : { contentType: 'application/json', body: '{"ok":true}' })
  })
  const rows = page.locator('#user-directory-table tbody tr')
  const modal = page.locator('.delete-modal')

  await rows.nth(1).getByRole('button', { name: 'Password', exact: true }).click()
  await expect(modal.getByLabel('Current password')).toHaveCount(0)
  await modal.getByRole('button', { name: 'Cancel' }).click()

  await rows.first().getByRole('button', { name: 'Password', exact: true }).click()
  await expect(modal.getByLabel('New password')).toHaveAccessibleDescription(/At least 12 characters/)
  await modal.getByLabel('New password').fill('next-Secret-123')
  await modal.getByLabel('Confirm password').fill('next-Secret-123')
  await expect(modal.getByRole('button', { name: 'Save' })).toBeDisabled()
  await modal.getByLabel('Current password').fill('wrong')
  await modal.getByRole('button', { name: 'Save' }).click()
  await expect(modal.getByRole('alert')).toHaveText('Current password is incorrect.')
  await modal.getByLabel('Current password').fill('right')
  await modal.getByRole('button', { name: 'Save' }).click()
  await expect(modal).toHaveCount(0)
  expect(bodies.at(-1)).toEqual({ password: 'next-Secret-123', current_password: 'right' })
})

test('a failed policy lookup can be retried without losing password input', async ({ page }) => {
  await stubUsers(page, 2)
  await expect(page.getByLabel('Minimum length')).toHaveValue('12')
  await page.route('**/api/v1/settings/password-policy', route => route.fulfill({ status: 404 }), { times: 1 })
  await page.locator('#user-directory-table tbody tr').nth(1).getByRole('button', { name: 'Password' }).click()
  const dialog = page.getByRole('dialog', { name: 'Change password' })
  await dialog.getByLabel('New password').fill('Sample reset phrase')
  await dialog.getByLabel('Confirm password').fill('Sample reset phrase')
  const submit = dialog.getByRole('button', { name: 'Save' })
  await expect(submit).toBeDisabled()
  await dialog.getByRole('button', { name: 'Retry' }).click()
  await expect(submit).toBeEnabled()
})

test('password settings apply to resets and new users only after a successful save', async ({ page }, testInfo) => {
  const state = await stubUsers(page, 2)
  const card = page.locator('.password-policy-card')
  const minimum = card.getByLabel('Minimum length')
  const save = card.getByRole('button', { name: 'Save password policy' })
  await expect(minimum).toHaveValue('12')
  await expect(save).toBeDisabled()
  for (const invalid of ['11', '257', '15.5', '']) {
    await minimum.fill(invalid)
    await expect(save).toBeDisabled()
  }
  await minimum.fill('16')
  for (const checkbox of await card.getByRole('checkbox').all()) await checkbox.check()
  state.rejectPolicy = true
  await save.click()
  await expect(card.getByRole('alert')).toContainText('permission')
  await expect(minimum).toHaveValue('16')
  const reset = page.locator('#user-directory-table tbody tr').nth(1).getByRole('button', { name: 'Password' })
  await reset.click()
  const dialog = page.getByRole('dialog', { name: 'Change password' })
  await expect(dialog.getByLabel('New password')).toHaveAccessibleDescription(/At least 12 characters/)
  await dialog.getByRole('button', { name: 'Cancel' }).click()

  state.rejectPolicy = false
  await save.click()
  await expect(card.getByRole('status')).toHaveText('Password policy saved.')
  await expect(save).toBeDisabled()
  expect(state.passwordPolicy).toEqual({
    min_length: 16, require_uppercase: true, require_lowercase: true, require_digit: true, require_symbol: true,
  })
  await card.evaluate(el => el.scrollIntoView({ block: 'center' }))
  await card.screenshot({ path: testInfo.outputPath('password-policy.png'), animations: 'disabled' })
  await reset.click()
  await expect(dialog.getByLabel('New password')).toHaveAccessibleDescription(/At least 16 characters.*Uppercase letter.*Lowercase letter.*Digit.*ASCII symbol/)
  await expect(dialog.getByLabel('Current password')).toHaveCount(0)
  const submit = dialog.getByRole('button', { name: 'Save' })
  for (const value of ['Long passphrase 1', 'Long passphrase 1!']) {
    await dialog.getByLabel('New password').fill(value)
    await dialog.getByLabel('Confirm password').fill(value)
    await expect(submit).toBeEnabled({ enabled: value.endsWith('!') })
  }
  await page.setViewportSize({ width: 390, height: 650 })
  await dialog.screenshot({ path: testInfo.outputPath('change-password.png') })
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('button', { name: 'Create User' }).click()
  const drawer = page.locator('.group-drawer')
  await expect(drawer.getByLabel('Password', { exact: true })).toHaveAccessibleDescription(/At least 16 characters/)
  await drawer.getByPlaceholder('e.g. jdoe').fill('test')
  await drawer.getByLabel('Password', { exact: true }).fill('short')
  await expect(drawer.getByRole('button', { name: 'Create User' })).toBeDisabled()
  await drawer.getByLabel('Password', { exact: true }).fill('Long passphrase 1!')
  await expect(drawer.getByRole('button', { name: 'Create User' })).toBeEnabled()
})

for (const width of [1280, 390]) {
  test(`user search and pagination fit at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 })
    await stubUsers(page)
    const card = page.locator('#panel-users > .section-card').first()
    await card.screenshot({ path: testInfo.outputPath(`users-${width}.png`), animations: 'disabled' })
    for (const selector of ['.user-directory-toolbar', '.user-directory-footer']) {
      const control = page.locator(selector)
      expect(await control.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
      const box = await control.boundingBox()
      expect(box!.x + box!.width).toBeLessThanOrEqual(width)
    }
  })
}
