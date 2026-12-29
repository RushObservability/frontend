import { expect, test, type Page } from '@playwright/test'
import { serviceDetail } from './service-detail'
import { queryReply, queryUrl } from './query-contract'
import type { Funnel } from '../../src/types'

const url = '/services?view=funnels&funnel=payment'
const dropSpan = {
  timestamp: 1798516800000000000, trace_id: '0123456789abcdef0123456789abcdef', span_id: '1234567890abcdef',
  service_name: 'payments', span_name: 'charge', http_method: 'POST', http_path: '/charge', http_status_code: 402,
  duration_ns: 15500000, status: 'STATUS_CODE_ERROR',
}
const steps = [
  { label: 'Attempted', service_name: 'payments', http_path_prefix: '/charge' },
  { label: 'Sent to Stripe', service_name: 'payments', http_path_prefix: 'stripe.charge' },
  { label: 'Approved', min_status_code: 200, max_status_code: 299 },
]

async function stub(page: Page, role = 'admin') {
  const funnels: Funnel[] = ['Search', 'Card payment', 'Sign in', 'Publish', 'Upload', 'Download'].map(
    name => ({ name, id: name === 'Card payment' ? 'payment' : name.toLowerCase(), steps, created_at: '' }),
  )
  const state = { counts: [100, 60, 30], ranges: [] as number[], failList: false, failRun: false, edits: [] as unknown[], failEdit: false, stepLists: true, ordered: undefined as boolean | undefined }
  await page.route('**/api/v1/**', async route => {
    const request = route.request()
    const path = queryUrl(request).pathname.slice('/api/v1/'.length)
    if (path === 'services/signals') return route.fulfill({ json: serviceDetail().signals })
    if (path === 'query/timeseries') return route.fulfill({ contentType: 'application/json', body: queryReply(route, { buckets: [] }) })
    if (path === 'auth/me') return route.fulfill({ json: { user: { id: 'tester', username: 'tester', role } } })
    if (path === 'tenants') return route.fulfill({ json: { tenants: [{ id: 'default', name: 'default', enabled: true }] } })
    if (path === 'funnels/payment' && request.method() === 'PUT') {
      const data = request.postDataJSON()
      state.edits.push(data)
      if (state.failEdit) return route.fulfill({ status: 503 })
      const saved = Object.assign(funnels.find(f => f.id === 'payment')!, data)
      return route.fulfill({ json: saved })
    }
    if (path === 'funnels' && request.method() === 'POST') {
      funnels.push({ ...request.postDataJSON(), id: 'new' })
      return route.fulfill({ json: { id: 'new', ok: true } })
    }
    if (path === 'funnels') return state.failList ? route.fulfill({ status: 503 }) : route.fulfill({ json: { funnels } })
    if (path === 'funnels/new' && request.method() === 'DELETE') return route.fulfill({ json: { ok: true } })
    if (path.endsWith('/drop-offs') || path.endsWith('/traces')) {
      const { cursor } = request.postDataJSON()
      return route.fulfill({ json: cursor
        ? { rows: [{ ...dropSpan, trace_id: 'abcdef0123456789abcdef0123456789' }], next_cursor: null }
        : { rows: [dropSpan], next_cursor: 'second-page' } })
    }
    if (path.endsWith('/run')) {
      const { from, to } = request.postDataJSON()
      state.ranges.push((Date.parse(to) - Date.parse(from)) / 60000)
      if (state.failRun) return route.fulfill({ status: 503 })
      const funnel = funnels.find(f => path === 'funnels/' + f.id + '/run')!
      return route.fulfill({ json: { funnel_id: funnel.id, ordered: state.ordered,
        step_query: state.ordered && state.stepLists ? { from, to, scope: 'steps-scope' } : undefined,
        drop_off_query: state.ordered ? { from, to, scope: 'report-scope' } : undefined, steps: funnel.steps.map(({ label }, i) => ({
        label, count: state.counts[i], pct_of_first: state.counts[i],
        pct_of_prev: i ? 100 * state.counts[i]! / (state.counts[i - 1] || 1) : 100,
        drop_off: i ? Math.max(0, state.counts[i - 1]! - state.counts[i]!) : 0,
      })) } })
    }
    return route.fulfill({ json: path === 'suggest/service_name' ? ['payments'] : {} })
  })
  return state
}

test('only ordered reports describe counts as completed traces', async ({ page }) => {
  const state = await stub(page)
  state.ordered = true
  await page.goto(url)
  await expect(page.locator('.comparison')).toContainText('Conversion rate')
  await expect(page.locator('.comparison')).toContainText('30 of 100 traces completed')
  await expect(page.locator('.funnel-report footer')).toContainText('HTTP status filters use span end times')
  state.ordered = undefined
  await page.getByRole('button', { name: 'Refresh funnel' }).click()
  await expect(page.locator('.comparison')).toContainText('Final vs. first step')
  await expect(page.locator('.funnel-report footer')).toContainText('independently')
  await expect(page.getByRole('button', { name: /dropped traces|traces that reached/ })).toHaveCount(0)
})

test('funnel compares against the first and previous steps, highlighting the largest absolute drop', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await stub(page)
  await page.goto(url)
  await expect(page.getByRole('heading', { name: 'Card payment' })).toBeVisible()
  await expect(page.locator('.comparison')).toContainText('30.0%')
  await expect(page.locator('.drop')).toContainText('40 fewer traces (40.0%)')
  await expect(page.locator('.highlight')).toContainText('Sent to Stripe')
  const approved = page.getByRole('row', { name: /Approved/ })
  await expect(approved).toContainText('30.0%')
  await expect(approved).toContainText('−30 (−50.0%)')
  await page.getByRole('button', { name: 'Show filters' }).click()
  await expect(approved).toContainText('HTTP 200–299')
  await expect(page.getByRole('row', { name: /Attempted/ })).toContainText('Path starts with /charge')
  await page.getByRole('searchbox', { name: 'Find a funnel' }).fill('UPL')
  await page.getByRole('button', { name: /Upload/ }).click()
  await expect(page).toHaveURL(/funnel=upload/)
})

test('a time change reruns the funnel and a late response cannot replace a newer selection', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const state = await stub(page)
  await page.goto(url)
  await expect(page.locator('.comparison')).toContainText('30.0%')
  const table = page.locator('.breakdown')
  expect(await table.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  const blocked = page.waitForRequest('**/funnels/payment/run')
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  await page.route('**/funnels/payment/run', async route => {
    await gate
    await route.fulfill({ json: { funnel_id: 'payment', steps: [{ count: 99 }, { count: 0 }, { count: 0 }] } })
  })
  await page.getByRole('button', { name: 'Last 1h' }).click()
  await page.getByRole('button', { name: 'Last 6h', exact: true }).click()
  const prior = await blocked
  const cancelled = page.waitForEvent('requestfailed', req => req === prior)
  state.counts = [10, 20, 25]
  await page.getByLabel('Choose funnel').selectOption({ label: 'Upload' })
  await expect(page.locator('.comparison')).toContainText('250.0%')
  await cancelled
  release()
  await expect(page.locator('tbody')).toContainText('+10 (+100.0%)')
  expect(state.ranges).toEqual([60, 360])
  await expect(page.locator('.highlight')).toHaveCount(0)
  await expect(page).toHaveURL(/funnel=upload/)
})

test('zero matches, missing baseline, and failed queries have distinct states and retries', async ({ page }) => {
  const state = await stub(page)
  state.failList = true
  await page.goto(url)
  await expect(page.getByText('Could not load funnels')).toBeVisible()
  state.failList = false
  state.failRun = true
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(page.getByText('Could not run funnel')).toBeVisible()
  state.failRun = false
  state.counts = [0, 0, 0]
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(page.getByText(/No traces matched these steps/)).toBeVisible()
  state.counts = [0, 20, 15]
  await page.getByRole('button', { name: 'Refresh funnel' }).click()
  await expect(page.locator('.comparison')).toContainText('No traces matched step 1')
  await expect(page.locator('tbody')).not.toContainText(/NaN|Infinity/)
  await expect(page.locator('.drop')).toContainText('5 fewer traces (25.0%)')
})

test('creating and deleting funnels keep the selected report and link in sync', async ({ page }) => {
  await stub(page)
  await page.goto(url)
  await page.getByRole('button', { name: 'New funnel' }).click()
  await page.getByPlaceholder('e.g. Checkout flow').fill('New checkout')
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(page).toHaveURL(/funnel=new/)
  await expect(page.locator('.comparison')).toContainText('60.0%')
  await page.getByRole('button', { name: 'Delete funnel' }).click()
  await expect(page.getByRole('alertdialog')).toContainText('New checkout')
  await page.getByRole('button', { name: 'Delete permanently' }).click()
  await expect(page).toHaveURL(/funnel=search/)
  await expect(page.locator('.comparison')).toContainText('30.0%')
})

test('read-only users can inspect filters without issuing a restricted run', async ({ page }) => {
  const state = await stub(page, 'read')
  await page.goto(url)
  await expect(page.getByText(/write access to run/)).toBeVisible()
  await expect(page.locator('tbody')).toContainText('HTTP 200–299')
  await expect(page.getByRole('button', { name: 'New funnel' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Edit funnel' })).toHaveCount(0)
  expect(state.ranges).toEqual([])
})

test('editing a saved funnel preserves its link and reruns the reordered steps', async ({ page }) => {
  const state = await stub(page)
  state.ordered = true
  await page.goto(url)
  await expect(page.locator('.comparison')).toContainText('30.0%')
  await page.getByRole('button', { name: 'Show filters' }).click()
  await page.getByRole('button', { name: 'Edit funnel' }).click()
  const editor = page.getByRole('dialog', { name: 'Edit funnel' })
  await expect(editor.getByLabel('Funnel name')).toHaveValue('Card payment')
  await editor.getByLabel('Funnel name').fill('Card authorization')
  await editor.getByLabel('Label', { exact: true }).first().fill('Started')
  await editor.getByRole('button', { name: 'Move step 2 up' }).click()
  await editor.getByRole('button', { name: 'Remove step 3' }).click()
  await expect(editor.getByRole('button', { name: 'Remove step 2' })).toBeDisabled()
  await editor.getByRole('button', { name: 'Add step' }).click()
  const last = editor.getByRole('region', { name: 'Step 3' })
  await last.getByLabel('Label').fill('Accepted')
  await last.getByLabel('Min status').fill('201')
  await last.getByLabel('Max status').fill('299')
  state.counts = [100, 50, 20]
  await editor.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.locator('.comparison')).toContainText('20 of 100 traces completed')
  await expect(page).toHaveURL(/funnel=payment/)
  await expect(page.getByRole('heading', { name: 'Card authorization' })).toBeVisible()
  await expect(page.getByRole('row', { name: /Accepted/ })).toContainText('HTTP 201–299')
  expect(state.edits).toEqual([{ name: 'Card authorization', steps: [
    steps[1], { ...steps[0], label: 'Started' }, { label: 'Accepted', min_status_code: 201, max_status_code: 299 },
  ] }])
  expect(state.ranges).toEqual([60, 60])
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Card authorization' })).toBeVisible()
})

test('mobile edits are isolated, validated and retained for retry after a failed save', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const state = await stub(page)
  await page.goto(url)
  const edit = page.getByRole('button', { name: 'Edit funnel' })
  const dialog = page.getByRole('dialog', { name: 'Edit funnel' })
  await edit.click()
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await dialog.getByLabel('Service').first().fill('unsaved')
  await dialog.getByRole('button', { name: 'Move step 3 up' }).click()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(edit).toBeFocused()
  await edit.click()
  await expect(dialog.getByLabel('Service').first()).toHaveValue('payments')
  const last = dialog.getByRole('region', { name: 'Step 3' })
  await expect(last.getByLabel('Min status')).toHaveValue('200')
  await last.getByLabel('Max status').fill('100')
  const save = dialog.getByRole('button', { name: 'Save changes' })
  await save.click()
  await expect(dialog.getByRole('alert')).toContainText('Step 3')
  expect(state.edits).toEqual([])
  await last.getByLabel('Max status').fill('')
  await last.getByLabel('Min status').fill('0')
  await dialog.getByLabel('Funnel name').fill('After retry')
  state.failEdit = true
  await save.click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await expect(dialog.getByLabel('Funnel name')).toHaveValue('After retry')
  await expect(page.getByLabel('Choose funnel').locator('option:checked')).toHaveText('Card payment')
  state.failEdit = false
  await save.click()
  await expect(dialog).toBeHidden()
  await expect(page.getByLabel('Choose funnel').locator('option:checked')).toHaveText('After retry')
  expect(state.edits).toHaveLength(2)
  expect(state.edits[1]).toEqual({ name: 'After retry', steps: [steps[0], steps[1], { label: 'Approved', min_status_code: 0 }] })
})

for (const path of ['/funnels', '/services/payments?tab=funnels']) {
  test('saved edits refresh the selection on ' + path, async ({ page }) => {
    const state = await stub(page)
    await page.goto(path)
    await page.getByText('Card payment', { exact: true }).first().click()
    await page.getByRole('button', { name: 'Edit funnel' }).click()
    await page.getByLabel('Funnel name').fill('Updated payment')
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByText('Updated payment', { exact: true })).toHaveCount(2)
    expect(state.edits).toEqual([{ name: 'Updated payment', steps }])
  })
}

test('each step opens its reached traces in the report window, including entrants and completions', async ({ page }) => {
  const state = await stub(page)
  state.ordered = true
  state.counts = [100, 60, 2]
  const report = page.waitForRequest('**/funnels/payment/run')
  await page.goto(url)
  const query = { ...(await report).postDataJSON(), scope: 'steps-scope' }
  for (const [index, step] of steps.entries()) {
    const number = index + 1
    const button = page.locator('.breakdown').getByRole('button', { name: 'View ' + state.counts[index] + ' traces that reached step ' + number + ', ' + step.label })
    const request = page.waitForRequest('**/funnels/payment/traces')
    await button.click()
    expect((await request).postDataJSON()).toEqual({ query, step: number, cursor: null })
    const drawer = page.getByRole('dialog', { name: 'Traces at step ' + number })
    await expect(drawer).toContainText(state.counts[index] + ' traces reached ' + step.label)
    await expect(drawer.getByRole('link')).toHaveAttribute('href', '/trace/' + dropSpan.trace_id + '?span=' + dropSpan.span_id)
    if (number === 3) {
      const next = page.waitForRequest('**/funnels/payment/traces')
      await drawer.getByRole('button', { name: 'Load more' }).click()
      expect((await next).postDataJSON()).toEqual({ query, step: 3, cursor: 'second-page' })
      await expect(drawer.getByRole('link')).toHaveCount(2)
      await expect(drawer).not.toContainText('Trace data changed')
    }
    await page.keyboard.press('Escape')
    await expect(button).toBeFocused()
  }
  await page.locator('.comparison').getByRole('button', { name: /reached step 3/ }).click()
  await expect(page.getByRole('dialog', { name: 'Traces at step 3' })).toBeVisible()
  expect(state.ranges).toHaveLength(1)
})

test('empty steps and older reports keep counts as text without disabling available drop-offs', async ({ page }) => {
  const state = await stub(page)
  state.ordered = true
  state.counts = [1, 0, 0]
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(url)
  const table = page.locator('.breakdown')
  const reached = table.getByRole('button', { name: /that reached/ })
  await expect(reached).toHaveCount(1)
  expect(await reached.evaluate(el => Math.min(el.offsetWidth, el.offsetHeight))).toBeGreaterThanOrEqual(24)
  await reached.click()
  const drawer = page.getByRole('dialog', { name: 'Traces at step 1' })
  await expect(drawer).toContainText('1 trace reached Attempted')
  await drawer.getByRole('button', { name: 'Close step traces' }).click()
  state.stepLists = false
  await page.getByRole('button', { name: 'Refresh funnel' }).click()
  await expect(table.getByRole('button', { name: /dropped trace/ })).toHaveCount(1)
  await expect(reached).toHaveCount(0)
})

test('the largest drop and step losses show only that transition in the original report window', async ({ page }) => {
  const state = await stub(page)
  state.ordered = true
  state.counts = [100, 60, 58]
  const report = page.waitForRequest('**/funnels/payment/run')
  await page.goto(url)
  const window = (await report).postDataJSON()
  const drawer = page.getByRole('dialog', { name: 'Dropped traces' })
  const largest = page.locator('.drop').getByRole('button')
  const summaryQuery = page.waitForRequest('**/funnels/payment/drop-offs')
  await largest.click()
  const query = { ...window, scope: 'report-scope' }
  expect((await summaryQuery).postDataJSON()).toEqual({ query, step: 2, cursor: null })
  await expect(drawer).toContainText('40 traces reached Attempted')
  await page.keyboard.press('Escape')
  await expect(drawer).toBeHidden()
  await expect(largest).toBeFocused()
  const stepQuery = page.waitForRequest('**/funnels/payment/drop-offs')
  await page.getByRole('button', { name: /View 2 dropped traces before step 3/ }).click()
  expect((await stepQuery).postDataJSON()).toEqual({ query, step: 3, cursor: null })
  await expect(drawer).toContainText('2 traces reached Sent to Stripe')
  const row = drawer.getByRole('row', { name: /402/ })
  await expect(row).toContainText('payments POST /charge')
  await expect(row).toContainText('15.5ms')
  const link = row.getByRole('link')
  await expect(link).toHaveAttribute('href', '/trace/' + dropSpan.trace_id + '?span=' + dropSpan.span_id)
  await expect(link).toHaveAttribute('target', '_blank')
  const next = page.waitForRequest('**/funnels/payment/drop-offs')
  await drawer.getByRole('button', { name: 'Load more' }).click()
  expect((await next).postDataJSON()).toEqual({ query, step: 3, cursor: 'second-page' })
  await expect(drawer.getByRole('link')).toHaveCount(2)
  await expect(drawer.getByRole('button', { name: 'Load more' })).toHaveCount(0)
  await drawer.getByRole('button', { name: 'Close dropped traces' }).click()
  await expect(page).toHaveURL(/funnel=payment/)
  expect(state.ranges).toHaveLength(1)
})

test('the mobile list retries failed queries and handles late data and stale reports', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const state = await stub(page)
  state.ordered = true
  state.counts = [100, 100, 99]
  let status = 503
  await page.route('**/funnels/payment/drop-offs', route => route.fulfill({ status, json: { rows: [], next_cursor: null } }))
  await page.goto(url)
  const button = page.locator('.breakdown').getByRole('button', { name: /View 1 dropped trace before step 3/ })
  await expect(page.getByRole('row', { name: /Sent to Stripe/ }).getByRole('button', { name: /dropped/ })).toHaveCount(0)
  await button.click()
  const drawer = page.getByRole('dialog', { name: 'Dropped traces' })
  await expect(drawer.getByRole('alert')).toContainText('Could not load')
  status = 200
  await drawer.getByRole('button', { name: 'Retry' }).click()
  await expect(drawer).toContainText('No dropped traces found')
  await page.keyboard.press('Escape')
  await expect(drawer).toBeHidden()
  status = 409
  await page.getByRole('button', { name: 'Refresh funnel' }).click()
  await button.click()
  await expect(drawer.getByRole('alert')).toContainText('The funnel changed')
  await expect(drawer.getByRole('button', { name: 'Retry' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(drawer).toBeHidden()
  await page.unroute('**/funnels/payment/drop-offs')
  await button.click()
  await expect(drawer.getByRole('link')).toBeVisible()
  expect(await drawer.locator('.list').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
})

for (const path of ['/funnels', '/services/payments?tab=funnels']) {
  test('step counts and drop-offs on ' + path + ' open the selected funnel’s traces', async ({ page }) => {
    const state = await stub(page)
    state.ordered = true
    await page.goto(path)
    await page.getByText('Card payment', { exact: true }).first().click()
    const reached = page.waitForRequest('**/funnels/payment/traces')
    await page.getByRole('button', { name: /View 60 traces that reached step 2/ }).click()
    expect((await reached).postDataJSON().step).toBe(2)
    const drawer = page.getByRole('dialog', { name: 'Traces at step 2' })
    await expect(drawer.getByRole('link')).toContainText(dropSpan.trace_id)
    await page.keyboard.press('Escape')
    await expect(drawer).toBeHidden()
    const request = page.waitForRequest('**/funnels/payment/drop-offs')
    await page.getByRole('button', { name: /View 40 dropped traces before step 2/ }).click()
    expect((await request).postDataJSON().step).toBe(2)
    await expect(page.getByRole('dialog', { name: 'Dropped traces' }).getByRole('link')).toContainText(dropSpan.trace_id)
  })
}
