import { describe, expect, it } from 'vitest'
import {
  containsSensitiveMaterial,
  tenantScopedStorageKey,
  userScopedStorageKey,
} from './storageScope'

describe('scoped browser storage', () => {
  it('requires an authenticated user and separates user/tenant values', () => {
    expect(userScopedStorageKey('theme', null)).toBeNull()
    expect(tenantScopedStorageKey('history', 'customer/a', 'user 1')).toBe(
      'rush:v2:user%201:customer%2Fa:history',
    )
  })

  it('detects common credential-shaped query material', () => {
    expect(containsSensitiveMaterial({ search: 'password=secret' })).toBe(true)
    expect(containsSensitiveMaterial({ query: 'service.name = articles' })).toBe(false)
  })

  it.each([
    { password: 'test-value' },
    { nested: { apiKey: 'test-value' } },
    { search: '{"token":"test-value"}' },
    { search: '"client_secret" : "test-value"' },
    { search: 'Authorization: Bearer test-value' },
    { search: 'postgres://user:test-value@db.local/app' },
    { filters: [{ field: 'attributes.password', op: 'eq', value: 'test-value' }] },
    { filters: [{ key: 'access_token', value: 'test-value' }] },
  ])('rejects credential-shaped structured queries: %j', value => {
    expect(containsSensitiveMaterial(value)).toBe(true)
  })

  it('keeps normal queries and rejects cyclic or excessively deep inputs', () => {
    expect(containsSensitiveMaterial({ filters: [{ field: 'service.name', op: 'eq', value: 'gateway' }], search: 'status=500' })).toBe(false)
    const cycle: Record<string, unknown> = {}
    cycle.self = cycle
    expect(containsSensitiveMaterial(cycle)).toBe(true)
    let nested: unknown = 'safe'
    for (let i = 0; i < 40; i++) nested = { nested }
    expect(containsSensitiveMaterial(nested)).toBe(true)
  })

  it.each([
    ['Rush query', 'rush_qry_' + 'a'.repeat(64)],
    ['Rush ingest', 'rush_ing_' + 'b'.repeat(64)],
    ...['p', 'o', 'u', 's', 'r'].map(kind => [`GitHub ${kind}`, `gh${kind}_` + 'c'.repeat(36)]),
    ['GitHub fine-grained', 'github_pat_' + 'd'.repeat(22) + '_' + 'e'.repeat(59)],
    ['Stripe secret', 'sk_live_' + 's'.repeat(24)],
    ['Stripe restricted', 'rk_test_' + 'r'.repeat(24)],
    ['OpenAI', 'sk-proj-' + 'o'.repeat(24)],
    ['Slack', 'xoxb-' + 'l'.repeat(24)],
    ['AWS access key', 'AKIA' + 'A'.repeat(16)],
    ['AWS temporary access key', 'ASIA' + 'B'.repeat(16)],
  ])('detects bare %s credentials in query values', (_name, credential) => {
    for (const value of [credential, `failed request ${credential} returned 403`, { filters: [{ field: 'Body', value: credential }] }, JSON.stringify({ search: credential })]) {
      expect(containsSensitiveMaterial(value)).toBe(true)
      // Repeated calls must not depend on regular-expression state.
      expect(containsSensitiveMaterial(value)).toBe(true)
    }
  })

  it.each(['rush_qry_', 'rush_ing_example', 'ghp_example', 'github_pat_example', 'sk_live_example', 'sk-proj-example', 'xoxb-example', 'service.name=github-api status=500'])('keeps short placeholders and ordinary searches: %s', query => {
    expect(containsSensitiveMaterial(query)).toBe(false)
  })
})
