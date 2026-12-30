import { expect, test, type Page } from '@playwright/test'

const revision = '129b903a6d230f202d9124ef95aaec55ea98abc0'
const synced = new Date(Date.now() - 600000).toISOString()
const payments = {
  name: 'payments', project: 'commerce', dest_namespace: 'production', dest_server: 'https://kubernetes.default.svc',
  repo: 'https://github.com/example/platform.git', path: 'apps/payments', target_revision: 'main',
  health_status: 'Degraded', sync_status: 'OutOfSync', sync_revision: revision, last_synced_at: synced,
}
const cart = {
  name: 'cart', kind: 'HelmRelease', namespace: 'commerce', ready: 'False', source: 'HelmRepository/stable',
  message: 'Upgrade timed out waiting for the cart deployment.', revision: '1.4.0', last_reconciled_at: synced,
}
const infra = {
  name: 'infrastructure', kind: 'Kustomization', namespace: 'flux-system', ready: 'True', source: 'GitRepository/platform',
  message: 'Applied manifests successfully.', revision: 'main@sha1:' + revision, last_reconciled_at: synced,
}
const source = {
  name: 'platform', namespace: 'flux-system', kind: 'GitRepository', ready: 'True', revision: infra.revision,
  url: 'https://github.com/example/platform-infrastructure.git', last_reconciled_at: synced, message: 'Artifact stored.',
}

async function setup(page: Page) {
  await page.addInitScript(() => {
    for (const addon of ['argocd', 'fluxcd']) localStorage.setItem('rush:v2:gitops-test:default:rush-' + addon + '-enabled', 'true')
  })
  const responses: Record<string, unknown> = {
    'auth/me': { user: { id: 'gitops-test', username: 'tester', role: 'admin' } },
    tenants: { tenants: [{ id: 'default', name: 'default', enabled: true }] },
    features: { argocd: true, fluxcd: true, sre_agent: true },
    'argocd/applications': { applications: [payments, { ...payments, name: 'gateway', health_status: 'Healthy', sync_status: 'Synced' }] },
    'argocd/applications/payments': {
      ...payments, health_message: 'Two replicas are unavailable.', operation_phase: 'Failed', operation_message: 'Sync failed.',
      conditions: [{ type: 'SyncError', message: 'Could not sync the deployment.', lastTransitionTime: synced }],
      sources: [payments, { repo: 'https://github.com/example/config.git', ref: 'values', target_revision: 'main' }],
      unhealthy_resources: [{ kind: 'Deployment', namespace: 'production', name: 'payments-api', status: 'OutOfSync',
        health: { status: 'Degraded', message: 'Readiness probe failed.' } }],
      history: [{ deployed_at: synced, revision, source_repo: payments.repo }], images: ['example/payments:v4.3'],
    },
    'fluxcd/resources': { resources: [cart, infra, { ...infra, name: 'staging', suspended: true }] },
    'fluxcd/resources/HelmRelease/cart': {
      ...cart, ready_reason: 'UpgradeFailed', chart: 'cart', chart_version: '1.5.0', interval: '5m',
      depends_on: ['commerce/database'], last_applied_revision: '1.4.0', last_attempted_revision: '1.5.0',
      conditions: [{ type: 'Stalled', status: 'True', message: cart.message, last_transition_time: synced }],
    },
    'fluxcd/resources/Kustomization/infrastructure': {
      ...infra, ready_reason: 'ReconciliationSucceeded', last_applied_revision: infra.revision, depends_on: [], conditions: [],
    },
    'fluxcd/sources': { sources: [source] },
  }
  await page.route('**/api/v1/**', route => {
    const key = new URL(route.request().url()).pathname.slice('/api/v1/'.length)
    return route.fulfill({ json: responses[key] ?? {} })
  })
}

test.beforeEach(async ({ page }) => setup(page))

test('ArgoCD shows controller details, nested resource health and history in the drawer and full page', async ({ page }) => {
  await page.goto('/integrations/argocd/applications')
  await page.getByRole('button', { name: 'Out of sync 1' }).click()
  await expect(page.getByRole('combobox', { name: 'Sync status' })).toHaveValue('OutOfSync')
  await page.getByRole('button', { name: 'All 2' }).click()
  await page.getByRole('button', { name: 'Degraded 1' }).click()
  await expect(page.getByRole('link', { name: 'gateway' })).toHaveCount(0)
  await page.getByRole('link', { name: 'payments' }).click()
  const dialog = page.getByRole('dialog', { name: 'payments details' })
  await expect(dialog).toContainText('Two replicas are unavailable.')
  await expect(dialog).toContainText('config.git')
  await dialog.getByRole('button', { name: /Review 1 unhealthy/ }).click()
  const resource = dialog.getByRole('row').filter({ hasText: 'payments-api' })
  await expect(resource).toContainText('Readiness probe failed.')
  await expect(resource).toContainText('Degraded')
  await expect(resource).toContainText('Out of sync')
  await expect(dialog.getByRole('button', { name: /Resources/ })).toBeFocused()
  await dialog.getByRole('button', { name: /Conditions/ }).click()
  await expect(dialog).toContainText('Could not sync the deployment.')
  await dialog.getByRole('button', { name: /History/ }).click()
  await expect(dialog).toContainText(revision.slice(0, 7))
  await dialog.getByRole('link', { name: 'Open full page' }).click()
  await expect(page).toHaveURL(/\/argocd\/payments$/)
  await expect(page.getByRole('heading', { name: 'payments', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Raw', exact: true }).click()
  await expect(page.locator('pre')).toContainText(revision)
})

test('Flux browses filtered workloads, keeps search and restores keyboard focus', async ({ page }) => {
  await page.goto('/integrations/fluxcd/workloads')
  const search = page.getByRole('searchbox', { name: 'Search workloads' })
  await search.fill('missing')
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await search.fill('a')
  const cartLink = page.getByRole('link', { name: 'cart', exact: true })
  await cartLink.press('Enter')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('commerce/database')
  await dialog.getByRole('button', { name: /Conditions/ }).click()
  await expect(dialog.getByText('Stalled = True')).toHaveAttribute('data-tone', 'error')
  await page.keyboard.press('j')
  await expect(dialog).toContainText(infra.message)
  await expect(dialog).toContainText(infra.revision)
  await page.keyboard.press('k')
  await expect(dialog).toContainText(cart.message)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(cartLink).toBeFocused()
  await expect(search).toHaveValue('a')
  await page.getByRole('row').filter({ hasText: 'infrastructure' }).click()
  await dialog.getByRole('link', { name: 'Open full page' }).click()
  await expect(page).toHaveURL(/\/fluxcd\/Kustomization\/infrastructure$/)
  await expect(page.getByText(infra.message)).toBeVisible()
})

test('Flux sources use the list response and fit a narrow screen', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/integrations/fluxcd/workloads')
  await page.getByRole('link', { name: 'Sources', exact: true }).click()
  await expect(page.getByRole('cell', { name: 'Ready' })).toBeInViewport()
  await page.getByRole('button', { name: 'platform', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText(source.url)
  await expect(dialog.getByRole('link', { name: 'Open full page' })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Copy revision' }).click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(source.revision)
  expect(await dialog.locator('.gitops-inspector').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await dialog.getByRole('button', { name: 'Close details' }).click()
  await expect(page.getByRole('button', { name: 'platform', exact: true })).toBeFocused()
})

test('retry a failed detail request without leaving the list', async ({ page }) => {
  const endpoint = '**/argocd/applications/payments'
  await page.route(endpoint, route => route.fulfill({ status: 503, json: { error: 'Unavailable' } }))
  await page.goto('/integrations/argocd/applications')
  await page.getByRole('link', { name: 'payments' }).click()
  const dialog = page.getByRole('dialog')
  const retry = dialog.getByRole('button', { name: 'Retry' })
  await expect(retry).toBeVisible()
  await page.unroute(endpoint)
  await retry.click()
  await expect(dialog).toContainText('Two replicas are unavailable.')
})

test('a slow response cannot replace the next workload', async ({ page }) => {
  const endpoint = '**/fluxcd/resources/HelmRelease/cart'
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  await page.route(endpoint, async route => {
    await gate
    await route.fallback()
  })
  await page.goto('/integrations/fluxcd/workloads')
  const request = page.waitForRequest(endpoint)
  await page.getByRole('link', { name: 'cart', exact: true }).click()
  await request
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Next resource' }).click()
  await expect(dialog).toContainText(infra.message)
  const response = page.waitForResponse(endpoint)
  release()
  await (await response).finished()
  await dialog.getByRole('button', { name: 'Raw' }).click()
  await expect(dialog.locator('pre')).toContainText(infra.message)
  await expect(dialog.locator('pre')).not.toContainText(cart.message)
})
