import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

describe('tenant-aware API transport', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.stubGlobal('localStorage', {
      getItem: vi.fn((key: string) => key === 'rush:v2:user-a:user:active-tenant' ? 'customer-a' : null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
      clear: vi.fn(),
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('scopes service-detail query and stream requests to the active tenant', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ version: 'v1', signal: 'spans', operation: 'timeseries', data: { buckets: [], grouped: false } }), { status: 200 }))
      .mockResolvedValueOnce(new Response('{}'))
      .mockResolvedValueOnce(new Response('{}'))
      .mockResolvedValueOnce(new Response('data: [DONE]\n\n', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const { setStorageUserId } = await import('./storageScope')
    setStorageUserId('user-a')
    const { useApi } = await import('./useApi')
    const api = useApi()

    await api.queryTimeseries({
      time_range: { from: '2026-01-01T00:00:00Z', to: '2026-01-01T01:00:00Z' },
      filters: [{ field: 'service_name', op: '=', value: 'articles' }],
    })
    await api.serviceSignals('orders & returns')
    await api.serviceOverview('orders & returns', 180, '5m', new AbortController().signal)
    expect(fetchMock.mock.calls[1]![0]).toBe('/api/v1/services/signals?service=orders+%26+returns')
    expect(fetchMock.mock.calls[2]![0]).toBe('/api/v1/services/overview?service=orders+%26+returns&minutes=180&interval=5m')
    await api.openInvestigationStream({ question: 'What changed?' })

    for (const [, init] of fetchMock.mock.calls) {
      expect((init?.headers as Record<string, string>)['X-Rush-Tenant']).toBe('customer-a')
      expect(init?.credentials).toBe('same-origin')
    }
  })

  it.each([
    [{ kind: 'dashboard', id: 'dash-1' }, 'dashboard:dash-1'],
    [{ kind: 'notebook', id: 'nb_2' }, 'notebook:nb_2'],
  ] as const)('names the %o source on dashboard-workload reads', async (source, expected) => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ version: 'v1', signal: 'spans', operation: 'timeseries', data: { buckets: [], grouped: false } }), { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const { setStorageUserId } = await import('./storageScope')
    setStorageUserId('user-a')
    const { useApi } = await import('./useApi')
    await useApi().queryTimeseries({
      time_range: { from: '2026-01-01T00:00:00Z', to: '2026-01-01T01:00:00Z' },
      filters: [],
    }, source)

    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>
    expect(headers['X-Rush-Tenant']).toBe('customer-a')
    expect(headers['X-Rush-Workload']).toBe('dashboard')
    expect(headers['X-Rush-Workload-Source']).toBe(expected)
  })

  it('sends no source for a bare dashboard workload or an unsaved id', async () => {
    const { workloadHeaders } = await import('./useApi')
    expect(workloadHeaders('dashboard')).toEqual({ 'X-Rush-Workload': 'dashboard' })
    expect(workloadHeaders({ kind: 'notebook', id: '' })).toEqual({ 'X-Rush-Workload': 'dashboard' })
    expect(workloadHeaders()).toBeUndefined()
  })

  it('does not share cached panel reads between different sources', async () => {
    const fetchMock = vi.fn().mockImplementation(async () =>
      new Response(JSON.stringify({ version: 'v1', signal: 'spans', operation: 'timeseries', data: { buckets: [], grouped: false } }), { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const { setStorageUserId } = await import('./storageScope')
    setStorageUserId('user-a')
    const { useApi } = await import('./useApi')
    const api = useApi()
    const req = { time_range: { from: '2026-01-01T00:00:00Z', to: '2026-01-01T01:00:00Z' }, filters: [] }
    await api.queryTimeseries(req, { kind: 'dashboard', id: 'dash-1' })
    await api.queryTimeseries(req, { kind: 'dashboard', id: 'dash-1' })
    await api.queryTimeseries(req, { kind: 'notebook', id: 'nb-1' })

    const sources = fetchMock.mock.calls.map(([, init]) => (init?.headers as Record<string, string>)['X-Rush-Workload-Source'])
    expect(sources).toEqual(['dashboard:dash-1', 'notebook:nb-1'])
  })

  it('deduplicates identical in-flight reads within the active tenant', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ services: [] }), { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const { setStorageUserId } = await import('./storageScope')
    setStorageUserId('user-a')
    const { useApi } = await import('./useApi')
    const api = useApi()

    const [first, second] = await Promise.all([api.getServices(), api.getServices()])

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(first).toEqual(second)
  })

  it('does not expose a legacy login token to frontend callers', async () => {
    const user = {
      id: 'user-1',
      username: 'operator',
      display_name: 'Operator',
      tenant_id: 'default',
      role: 'write',
    }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ user, token: 'legacy-session-bearer' }), { status: 200 }),
    ))

    const { useApi } = await import('./useApi')
    const response = await useApi().login('operator', 'password')

    expect(response).toEqual({ user })
    expect(response).not.toHaveProperty('token')
  })

  it('preserves the HTTP status when login credentials are rejected', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(null, { status: 401 }),
    ))

    const { useApi } = await import('./useApi')

    await expect(useApi().login('operator', 'wrong-password')).rejects.toMatchObject({
      status: 401,
    })
  })

  it('shows the message of a 4xx error envelope but never a 5xx or raw body', async () => {
    const message = 'channel secrets need RUSH_CONFIG_ENCRYPTION_KEY to be configured'
    const envelope = (status: number) => new Response(
      JSON.stringify({ error: { code: 'config_encryption_key_missing', message, request_id: 'r-1' } }),
      { status, headers: { 'Content-Type': 'application/json' } },
    )
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(envelope(409))
      .mockResolvedValueOnce(envelope(503))
      .mockResolvedValueOnce(new Response('SELECT secret FROM users', { status: 400 })))

    const { useApi } = await import('./useApi')
    const api = useApi()
    const channel = { name: 'ops', channel_type: 'slack', config: {} }

    await expect(api.createChannel(channel)).rejects.toMatchObject({ status: 409, message })
    await expect(api.createChannel(channel)).rejects.toThrow('temporarily unavailable')
    await expect(api.createChannel(channel)).rejects.toThrow('was not accepted')
  })

  it('encodes identifiers as single URL path segments', async () => {
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(
      new Response(JSON.stringify({}), { status: 200 }),
    ))
    vi.stubGlobal('fetch', fetchMock)

    const { useApi } = await import('./useApi')
    const api = useApi()
    await api.getTrace('trace/with spaces?#')
    await api.getDashboard('dashboard/with spaces')
    await api.getSlo('slo/with spaces')
    await api.getAnomalyRule('rule/with spaces')
    await api.getMonitor('monitor/with spaces')

    expect(fetchMock.mock.calls.map(call => call[0])).toEqual([
      '/api/v1/traces/trace%2Fwith%20spaces%3F%23',
      '/api/v1/dashboards/dashboard%2Fwith%20spaces',
      '/api/v1/slos/slo%2Fwith%20spaces',
      '/api/v1/anomaly-rules/rule%2Fwith%20spaces',
      '/api/v1/monitors/monitor%2Fwith%20spaces',
    ])
  })

  it('passes admin-selected scopes to ingest metering endpoints', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        tenant_id: 'all', from: '', to: '', signals: {},
        totals: { events_count: 0, bytes_count: 0 },
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        tenant_id: 'customer-a', interval: 'hour', buckets: [],
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        interval: 'day', buckets: [],
      }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const { useApi } = await import('./useApi')
    const api = useApi()
    await api.getUsageMeteringSummary({ global: true })
    await api.getUsageMeteringBreakdown({ tenant_id: 'customer-a', interval: 'hour' })
    await api.getUsageMeteringTenantBreakdown({ interval: 'day' })

    const summaryUrl = new URL(fetchMock.mock.calls[0]?.[0], 'http://rush.local')
    const breakdownUrl = new URL(fetchMock.mock.calls[1]?.[0], 'http://rush.local')
    const tenantBreakdownUrl = new URL(fetchMock.mock.calls[2]?.[0], 'http://rush.local')
    expect(summaryUrl.searchParams.get('global')).toBe('true')
    expect(breakdownUrl.searchParams.get('tenant_id')).toBe('customer-a')
    expect(breakdownUrl.searchParams.get('interval')).toBe('hour')
    expect(tenantBreakdownUrl.pathname).toBe('/api/v1/usage/tenant-breakdown')
    expect(tenantBreakdownUrl.searchParams.get('interval')).toBe('day')
  })

  it('passes the Usage tenant scope to inventory and cardinality reads', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        usage: [], total: 0, unused: [], cardinality: [],
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        metric_name: 'http_requests_total', labels: [], total_series: 0,
      }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const { useApi } = await import('./useApi')
    const api = useApi()
    await api.getUsage({ global: true, days: 30 })
    await api.getLabelBreakdown('http_requests_total', { tenant_id: 'test' })

    const usageUrl = new URL(fetchMock.mock.calls[0]?.[0], 'http://rush.local')
    const cardinalityUrl = new URL(fetchMock.mock.calls[1]?.[0], 'http://rush.local')
    expect(usageUrl.searchParams.get('global')).toBe('true')
    expect(usageUrl.searchParams.get('days')).toBe('30')
    expect(cardinalityUrl.searchParams.get('tenant_id')).toBe('test')
  })

  it('passes an abort signal to monitor list refreshes', async () => {
    let requestSignal: AbortSignal | undefined
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      requestSignal = init?.signal ?? undefined
      return new Promise<Response>((_resolve, reject) => {
        requestSignal?.addEventListener('abort', () => reject(requestSignal?.reason), { once: true })
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const { useApi } = await import('./useApi')
    const controller = new AbortController()
    const request = useApi().listMonitors(controller.signal)
    await Promise.resolve()
    await Promise.resolve()

    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/monitors')
    expect(requestSignal?.aborted).toBe(false)
    controller.abort()
    await expect(request).rejects.toMatchObject({ name: 'AbortError' })
    expect(requestSignal?.aborted).toBe(true)
  })

  it('uses the admin-only inventory and revocation routes for session controls', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ sessions: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const { useApi } = await import('./useApi')
    const api = useApi()
    await api.listAuthSessions(true)
    await api.revokeAuthSession('f76df181-95e0-4e91-a24f-12f3d10daa5a', true)

    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/auth/admin/sessions')
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      '/api/v1/auth/admin/sessions/f76df181-95e0-4e91-a24f-12f3d10daa5a',
    )
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe('DELETE')
  })

  it('sends coordinated Explore searches with tenant scope and caller cancellation', async () => {
    const fetchMock = vi.fn((_path: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => {
        reject(new DOMException('aborted', 'AbortError'))
      }, { once: true })
    }))
    vi.stubGlobal('fetch', fetchMock)

    const { setStorageUserId } = await import('./storageScope')
    setStorageUserId('user-a')
    const { useApi } = await import('./useApi')
    const controller = new AbortController()
    const pending = useApi().queryExplore({
      signal: 'spans',
      time_range: { from: '2026-08-10T00:00:00Z', to: '2026-08-10T01:00:00Z' },
      filters: [{ field: 'service_name', op: '=', value: 'gateway' }],
      search: 'POST',
      interval: '1m',
    }, controller.signal)

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [path, init] = fetchMock.mock.calls[0]!
    const forwardedSignal = init.signal as AbortSignal
    const headers = init.headers as Record<string, string>
    expect(path).toBe('/api/v1/query/execute')
    expect(forwardedSignal).toBeInstanceOf(AbortSignal)
    expect(headers['X-Rush-Tenant']).toBe('customer-a')
    expect(JSON.parse(init.body as string)).toMatchObject({ signal: 'spans', search: 'POST' })
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(forwardedSignal.aborted).toBe(true)
  })

  it('sends current_password only when the password change needs step-up', async () => {
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(new Response('{"ok":true}', { status: 200 })))
    vi.stubGlobal('fetch', fetchMock)

    const { setStorageUserId } = await import('./storageScope')
    setStorageUserId('user-a')
    const { useApi } = await import('./useApi')
    const api = useApi()
    await api.changeUserPassword('user-a', 'new-secret', 'old-secret')
    await api.changeUserPassword('user-b', 'reset-secret')

    expect(fetchMock.mock.calls[0]![0]).toBe('/api/v1/users/user-a/password')
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({ password: 'new-secret', current_password: 'old-secret' })
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body)).toEqual({ password: 'reset-secret' })
  })

  it('sends parse-promql the query field with hints inside the server limits', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"promql":"up","confidence":0.9}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const { setStorageUserId } = await import('./storageScope')
    setStorageUserId('user-a')
    const { useApi, promqlMetricHints } = await import('./useApi')
    const names = ['x'.repeat(129), ...Array.from({ length: 60 }, (_, i) => `metric_${i}`)]
    await expect(useApi().parsePromql('request rate', names)).resolves.toEqual({ promql: 'up', confidence: 0.9 })

    const [path, init] = fetchMock.mock.calls[0]!
    expect(path).toBe('/api/v1/parse-promql')
    const body = JSON.parse(init.body as string)
    expect(body.query).toBe('request rate')
    expect(body).not.toHaveProperty('text')
    expect(body.metric_names).toHaveLength(50)
    expect(body.metric_names[0]).toBe('metric_0')
    expect(promqlMetricHints(Array.from({ length: 40 }, () => 'm'.repeat(120))).join('').length).toBeLessThanOrEqual(4096)
  })

  it.each(['logs', 'spans'] as const)('scopes natural-language %s parsing to the current tenant', async mode => {
    const parsed = { filters: [{ field: 'service_name', op: '=', value: 'checkout' }], search: 'timeout', confidence: 0.9 }
    const fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify(parsed), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const { setStorageUserId } = await import('./storageScope')
    setStorageUserId('user-a')
    const { useTenant } = await import('./useTenant')
    const { useApi } = await import('./useApi')
    const api = useApi()
    for (const tenant of ['customer-a', 'customer-b']) {
      useTenant().activeTenant.value = tenant
      await expect(api.parseQuery('checkout timeout', mode)).resolves.toEqual(parsed)
      const [path, init] = fetchMock.mock.calls.at(-1)!
      expect(path).toBe('/api/v1/parse-query')
      expect(init.method).toBe('POST')
      expect(init.credentials).toBe('same-origin')
      expect(init.headers['X-Rush-Tenant']).toBe(tenant)
      expect(JSON.parse(init.body)).toEqual({ query: 'checkout timeout', mode })
    }
  })

  it('does not invalidate analytics reads after parsing natural language', async () => {
    const fetchMock = vi.fn().mockImplementation(async (path: string) => new Response(JSON.stringify(
      path.endsWith('/parse-query') ? { filters: [], search: 'timeout', confidence: 0.9 }
        : { version: 'v1', signal: 'spans', operation: 'timeseries', data: { buckets: [], grouped: false } },
    ), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const { setStorageUserId } = await import('./storageScope')
    setStorageUserId('user-a')
    const { useApi } = await import('./useApi')
    const api = useApi()
    const query = { time_range: { from: '2026-01-01T00:00:00Z', to: '2026-01-01T01:00:00Z' }, filters: [] }
    await api.queryTimeseries(query)
    await api.parseQuery('timeout', 'logs')
    await api.queryTimeseries(query)
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual(['/api/v1/query/execute', '/api/v1/parse-query'])
  })
})
