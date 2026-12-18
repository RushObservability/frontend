import { test, expect } from '@playwright/test'

for (const initialPolicy of ['deny', 'group', 'new'] as const) {
  test(`SSO wizard preserves ${initialPolicy === 'new' ? 'new-provider defaults' : initialPolicy + ' admission'}`, async ({ page }) => {
    let provider: Record<string, unknown> | null = initialPolicy === 'new' ? null : {
      id: 'existing-provider', name: 'Test IdP', protocol: 'oidc', enabled: true,
      admission_policy: initialPolicy, jit_provisioning: initialPolicy !== 'deny',
      default_group_id: initialPolicy === 'group' ? 'restricted-group' : '',
    }
    let saved: Record<string, unknown> | undefined
    await page.route('**/runtime-config.js', route => route.fulfill({ contentType: 'application/javascript', body: '' }))
    await page.route('**/api/v1/**', async route => {
      const path = new URL(route.request().url()).pathname
      let body: unknown = { keys: [], groups: [], users: [], links: [], channels: [], skills: [], providers: [], mappings: [], sessions: [], routes: [] }
      if (path === '/api/v1/auth/me') body = { user: { id: 'admin', username: 'admin', role: 'admin' } }
      if (path === '/api/v1/tenants') body = { tenants: [{ id: 'default', name: 'default', enabled: true }] }
      if (path === '/api/v1/groups') body = { groups: [{ id: 'restricted-group', name: 'Restricted', permissions: ['read'], scopes: ['all'], tenant_ids: ['default'], description: '', system: false, created_at: '' }] }
      if (path === '/api/v1/sso/providers') {
        if (route.request().method() === 'POST') {
          saved = route.request().postDataJSON()
          // The API keeps omitted admission fields when updating a provider.
          provider = { ...provider, ...saved, id: provider?.id ?? 'new-provider' }
          body = { id: provider.id, ok: true }
        } else body = { providers: provider ? [provider] : [] }
      }
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) })
    })
    await page.goto('/settings#auth')
    await page.getByRole('button', { name: initialPolicy === 'new' ? 'Configure SSO' : 'Reconfigure', exact: true }).click()
    await page.getByRole('button', { name: 'Custom OIDC', exact: false }).click()
    await page.getByRole('button', { name: "I'll set it up myself", exact: false }).click()
    await page.getByPlaceholder('e.g. Keycloak, Auth0').fill('Updated IdP')
    await page.getByPlaceholder('https://your-idp.example.com', { exact: true }).fill('https://idp.example.test')
    await page.getByPlaceholder('client-id', { exact: true }).fill('test-client')
    await page.getByPlaceholder('client-secret', { exact: true }).fill('test-client-value')
    await page.getByRole('button', { name: 'Next', exact: true }).click()
    await page.getByRole('button', { name: 'Next', exact: true }).click()
    await page.getByRole('button', { name: 'Save SSO', exact: true }).click()
    await expect.poll(() => saved?.name).toBe('Updated IdP')
    await expect(page.locator('.wizard-modal')).toHaveCount(0)
    expect(provider?.admission_policy).toBe(initialPolicy === 'new' ? 'global_viewer' : initialPolicy)
    expect(provider?.default_group_id).toBe(initialPolicy === 'group' ? 'restricted-group' : '')
    expect(provider?.jit_provisioning).toBe(initialPolicy !== 'deny')
    if (initialPolicy !== 'new') {
      expect(saved?.id).toBe('existing-provider')
      expect(saved).not.toHaveProperty('admission_policy')
      expect(saved).not.toHaveProperty('jit_provisioning')
      expect(saved).not.toHaveProperty('default_group_id')
    }
  })
}
