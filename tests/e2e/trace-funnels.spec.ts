import { expect, test, type Page } from '@playwright/test'
import { serviceDetail } from './service-detail'
import { queryReply, queryUrl } from './query-contract'
import type { Funnel } from '../../src/types'

const url = '/services?view=funnels&funnel=payment'
const steps = [
  { label: 'Attempted', service_name: 'payments', http_path_prefix: '/charge' },
  { label: 'Sent to Stripe', service_name: 'payments', http_path_prefix: 'stripe.charge' },
  { label: 'Approved', min_status_code: 200, max_status_code: 299 },
]

async function stub(page: Page, role = 'admin') {
  const funnels: Funnel[] = ['Search', 'Card payment', 'Sign in', 'Publish', 'Upload', 'Download'].map(
    name => ({ name, id: name === 'Card payment' ? 'payment' : name.toLowerCase(), steps, created_at: '' }),
  )
  const state = { counts: [100, 60, 30], ranges: [] as number[], failList: false, failRun: false, edits: [] as unknown[], failEdit: false, ordered: undefined as boolean | undefined }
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
    if (path.endsWith('/run')) {
      const { from, to } = request.postDataJSON()
      state.ranges.push((Date.parse(to) - Date.parse(from)) / 60000)
      if (state.failRun) return route.fulfill({ status: 503 })
      const funnel = funnels.find(f => path === 'funnels/' + f.id + '/run')!
      return route.fulfill({ json: { funnel_id: funnel.id, ordered: state.ordered, steps: funnel.steps.map(({ label }, i) => ({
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
