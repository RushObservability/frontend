import { expect, test, type Page } from '@playwright/test'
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
  const state = { counts: [100, 60, 30], ranges: [] as number[], failList: false, failRun: false, ordered: undefined as boolean | undefined }
  await page.route('**/api/v1/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname.slice('/api/v1/'.length)
    if (path === 'auth/me') return route.fulfill({ json: { user: { id: 'tester', username: 'tester', role } } })
    if (path === 'tenants') return route.fulfill({ json: { tenants: [{ id: 'default', name: 'default', enabled: true }] } })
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
      return route.fulfill({ json: { funnel_id: funnel.id, ordered: state.ordered, steps: funnel.steps.map(({ label }, i) => ({ label, count: state.counts[i] })) } })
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
  expect(state.ranges).toEqual([])
})
