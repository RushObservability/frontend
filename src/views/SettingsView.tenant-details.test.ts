import { describe, expect, it } from 'vitest'
import source from './SettingsView.vue?raw'

describe('settings tenant detail loading', () => {
  it('does not fetch per-tenant signals and retention when Settings opens', () => {
    const mounted = source.match(/onMounted\(\(\) => \{[\s\S]*?\n\}\)/)?.[0]
    expect(mounted).toBeDefined()
    expect(mounted).not.toContain('loadAllTenantRetention()')
    expect(mounted).not.toContain('loadAllTenantSignals()')
  })

  it('loads them once the Tenants section is shown, with bounded concurrency', () => {
    expect(source).toContain("if (tenantDetailsLoaded || activeTab.value !== 'tenants' || !tenants.value.length) return")
    expect(source).not.toMatch(/Promise\.allSettled\(\s*tenants\.value\.map/)
    expect(source.match(/settleWithLimit\(tenants\.value, TENANT_DETAIL_CONCURRENCY,/g)).toHaveLength(2)
  })
})
