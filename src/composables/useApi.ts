import { ref } from 'vue'
import type { ProfileQuery, ProfileResult, ProfileSeries } from '../lib/profiles'
import type { QualityResponse } from '../lib/telemetryQuality'
import type { WasteResponse } from '../lib/noiseWaste'
import type { LogView } from '../lib/logViews'
import { useTenant } from './useTenant'
import type { ExploreDefault } from './useFeatures'
import { encodePathSegment } from '../lib/url'
import { authenticatedFetch, assertCurrentSession, getSessionGeneration, onSessionChanged } from './authSession'
import { storageUserId } from './storageScope'
import { publicApiErrorMessage, safeApiErrorMessage } from '../lib/apiError'
import { apiOperation, recordApiMetric, requestOutcome } from '../lib/apiTelemetry'
import { adaptQuery, decodeQuery, metricsQuery, QUERY_ENDPOINT } from '../lib/queryContract'
import {
  analyticsRequestCoordinator,
  analyticsSupersessionKey,
  invalidateAnalyticsRequests,
  isIdempotentAnalyticsPost,
} from '../lib/analyticsRequestCache'
import type {
  ApiKeyRole,
  ApiSavedQuery,
  SavedQueryGroup,
  SavedQueryInput,
  AuthUser,
  AuthSession,
  TraceResponse,
  QueryRequest,
  RushEvent,
  CountBucket,
  ServiceEntry,
  GroupResponse,
  TimeseriesResponse,
  Dashboard,
  DashboardDefaults,
  DashboardVariable,
  DashboardWithWidgets,
  DashboardTemplate,
  DashboardExport,
  DashboardVersion,
  DashboardVersionSummary,
  Widget,
  NotificationChannel,
  NotificationLogEntry,
  AlertRoute,
  AlertRouteInput,
  Slo,
  SloEvent,
  SloMaintenanceWindow,
  DeployMarker,
  Filter,
  ServiceGraph,
  ServiceTagBreakdown,
  ServiceTagDimension,
  ServiceSignals,
  ServiceOverview,
  EndpointsResponse,
  ServiceErrorsResponse,
  PromVectorResponse,
  PromMatrixResponse,
  PromMatrixResult,
  ApiKey,
  ApiKeyCreated,
  ServiceLink,
  LogRecord,
  StatsResponse,
  PartitionStorageResponse,
  UsageResponse,
  LabelBreakdownResponse,
  UsageMeteringSummary,
  UsageMeteringBreakdown,
  UsageMeteringTenantBreakdown,
  UsageMeteringTenantsResponse,
  AnomalyRule,
  AnomalyEvent,
  AnomalyEventWithRule,
  CorrelationResponse,
  AnomalyEventEvidence,
  AIAnalysisResponse,
  RumRecord,
  RumVitalsSummary,
  RumAppVitalRow,
  RumPageStats,
  RumIssue,
  RumIssueDetail,
  RumIssueStatus,
  RumSessionSummary,
  RumSessionsRequest,
  RumSessionTrace,
  RumTraceSession,
  RumAppEntry,
  RumAppOverview,
  RumCohortReport,
  RumSummary,
  RumSourceMap,
  RumAnalyticsBatch,
  RumAnalyticsTotals,
  RumBreakdownDimension,
  RumBreakdownRow,
  RumPageVitalRow,
  RumPageBackendEndpoint,
  RumHeatmap,
  RumRemoteConfig,
  ArgoApp,
  ArgoAppDetail,
  ArgoAppSet,
  FluxResource,
  FluxSource,
  FluxResourceDetail,
  K8sSummary,
  K8sResource,
  K8sResourceDetail,
  CustomSkill,
  CreateCustomSkillRequest,
  UpdateCustomSkillRequest,
  Group,
  Tenant,
  TenantRetention,
  TenantRetentionRules,
  TenantSignals,
  SignalFlags,
  GlobalRetention,
  User,
  SsoProvider,
  IdpGroupMapping,
  SsoStatus,
  SetupToken,
  LlmProvider,
  LlmProviderInput,
  LlmModel,
  LlmModelInput,
  SreAgentModelOption,
  SetupTokenValidation,
  InvestigationSession,
  InvestigationTurn,
  InvestigationTemplate,
  BubbleUpRequest,
  BubbleUpResponse,
  Monitor,
  MonitorEvent,
  MonitorPreview,
  ForecastResource,
  MaintenanceWindow,
  CreateMaintenanceWindowRequest,
  Funnel,
  FunnelStep,
  FunnelResult,
  FunnelTraceQuery,
  FunnelEntrySpan,
  MetricFirewallRule,
  MetricFirewallSample,
  MetricFirewallPreviewResult,
  MetricFirewallInput,
  TraceSamplingPolicy,
  TraceSamplingDraft,
  TraceSamplingPreviewResult,
  TraceSamplingOption,
  AuditListResponse,
  AuditQueryParams,
  AuditVerifyResponse,
  ExploreSearchRequest,
  ExploreSearchResponse,
  QueryLimitsConfig,
  QueryLimitsResponse,
  Notebook,
  NotebookCell,
  NotebookCellType,
  NotebookWithCells,
} from '../types'

const API_BASE = '/api/v1'

interface GuestSession {
  guest: true
  user: null
  tenants?: Pick<Tenant, 'name' | 'signals'>[]
}

export interface GuestAccess {
  guest_access: boolean
  tenant_mode: 'selected' | 'all'
  allowed_tenants: string[]
}

interface AuthResponse {
  guest?: false
  user: AuthUser
  session?: {
    activity_interval_seconds?: number
    idle_timeout_seconds?: number
    idle_remaining_seconds?: number
  }
}

export interface PasswordPolicy {
  min_length: number
  require_uppercase: boolean
  require_lowercase: boolean
  require_digit: boolean
  require_symbol: boolean
}

export interface PasswordPolicySettings {
  policy: PasswordPolicy
  min_length_floor: number
  min_length_ceiling: number
  max_bytes: number
}

export interface SessionTimeoutSettings {
  idle_timeout_seconds: number
  absolute_timeout_seconds: number
  min_idle_timeout_seconds: number
  default_idle_timeout_seconds: number
}
// Identical read requests are common when a view is mounted, refreshed, and
// reacts to a URL/variable change at nearly the same time. Share the promise
// for the active tenant so those callers consume one response body and one
// backend request. Mutations and caller-cancelable reads stay independent.
const inFlightReads = new Map<string, Promise<string>>()
onSessionChanged(() => {
  inFlightReads.clear()
  invalidateAnalyticsRequests()
})

function parseResponseBody<T>(body: string): T {
  return (body ? JSON.parse(body) : null) as T
}

async function responseError(response: Response, context?: string): Promise<Error & { status: number; retryAfterMs?: number }> {
  let message = safeApiErrorMessage(response.status, context)
  // Only a 4xx JSON error envelope is read, for its public message. Other bodies
  // may contain stack traces, SQL, internal paths, or integration details.
  if (response.status >= 400 && response.status < 500 && response.headers.get('Content-Type')?.includes('application/json')) {
    try { message = publicApiErrorMessage(response.status, await response.text()) ?? message } catch { /* keep the status copy */ }
  } else {
    try { await response.body?.cancel() } catch { /* best effort: release the body */ }
  }
  const error = new Error(message) as Error & {
    status: number
    retryAfterMs?: number
  }
  error.status = response.status
  const retryAfter = response.headers.get('Retry-After')
  if (!retryAfter) return error
  const seconds = Number(retryAfter)
  const delay = Number.isFinite(seconds)
    ? seconds * 1_000
    : Date.parse(retryAfter) - Date.now()
  if (Number.isFinite(delay) && delay >= 0) error.retryAfterMs = delay
  return error
}

/** The saved dashboard or notebook a read belongs to. */
export type WorkloadSource = { kind: 'dashboard' | 'notebook'; id: string }
/**
 * Panel-style reads. The server grants the dashboard pool only when the
 * source names a dashboard/notebook the session can read; a bare 'dashboard'
 * (or an empty id) keeps the client-side panel caching but runs as interactive.
 */
export type Workload = 'dashboard' | WorkloadSource

export function workloadHeaders(workload?: Workload): Record<string, string> | undefined {
  if (!workload) return undefined
  if (typeof workload === 'string' || !workload.id) return { 'X-Rush-Workload': 'dashboard' }
  return { 'X-Rush-Workload': 'dashboard', 'X-Rush-Workload-Source': `${workload.kind}:${workload.id}` }
}

function requestHeaders(input: HeadersInit | undefined, tenant: string): Record<string, string> {
  const headers: Record<string, string> = {}
  if (input instanceof Headers) input.forEach((value, key) => { headers[key] = value })
  else if (Array.isArray(input)) {
    for (const [key, value] of input) headers[key] = value
  } else if (input) Object.assign(headers, input)

  const set = (name: string, value: string) => {
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === name.toLowerCase()) delete headers[key]
    }
    headers[name] = value
  }
  if (!Object.keys(headers).some(key => key.toLowerCase() === 'content-type')) {
    headers['Content-Type'] = 'application/json'
  }
  set('X-Rush-Tenant', tenant)
  return headers
}

export interface ApiRequestOptions extends RequestInit {
  /**
   * Whether a successful non-GET request clears (and aborts) this user's
   * analytics requests. Defaults to true. Pass false only for POSTs that change
   * no data, such as the session heartbeat or read-only lookups; otherwise
   * their response aborts searches started by the same click. Identity and
   * tenant changes invalidate separately and are unaffected by this flag.
   */
  invalidatesAnalytics?: boolean
}

export async function apiRequest<T>(path: string, requestOptions?: ApiRequestOptions): Promise<T> {
  const started = performance.now()
  const generation = getSessionGeneration()
  let outcome = 'success', status: number | undefined = 200, cancellation = 'none'
  try { return await executeApiRequest<T>(path, requestOptions) }
  catch (error) {
    outcome = requestOutcome(error)
    status = (error as { status?: number } | null)?.status ?? (['decode_error', 'body_error'].includes(outcome) ? 200 : undefined)
    if (outcome === 'cancelled') cancellation = requestOptions?.signal?.aborted ? 'caller'
      : generation !== getSessionGeneration() ? 'session_changed' : 'superseded_or_invalidated'
    throw error
  } finally {
    recordApiMetric('frontend_api_request', apiOperation(path), requestOptions?.method || 'GET', outcome, performance.now() - started, status, cancellation)
  }
}

export class UnsupportedRumGrouping extends Error {
  readonly status = 400
}

async function executeApiRequest<T>(path: string, requestOptions?: ApiRequestOptions): Promise<T> {
  const { invalidatesAnalytics = true, ...options } = requestOptions ?? {}
  const generation = getSessionGeneration()
  const { activeTenant } = useTenant()
  const tenant = activeTenant.value
  const userId = storageUserId.value || 'anonymous'
  const method = (options.method || 'GET').toUpperCase()
  const analytics = isIdempotentAnalyticsPost(path, method)
  const canDeduplicate = method === 'GET' && !options?.signal
  const requestKey = canDeduplicate ? `${generation}:${userId}:${tenant}:${path}` : undefined
  const existing = requestKey ? inFlightReads.get(requestKey) : undefined
  if (existing) {
    const body = await existing
    assertCurrentSession(generation)
    return parseResponseBody<T>(body)
  }

  const headers = requestHeaders(options?.headers, tenant)
  // Discover the allowed tenants before selecting one. The default may be private.
  if (path === '/auth/me' && !storageUserId.value) delete headers['X-Rush-Tenant']
  const sent = new Headers(headers)
  const workload = sent.get('X-Rush-Workload') || 'interactive'
  // The source can change the server's pool and time-window answer, so it keys the cache too.
  const variant = sent.get('X-Rush-Workload-Source') || workload
  const unified = method === 'POST' && typeof options.body === 'string'
    ? adaptQuery(path, JSON.parse(options.body)) : undefined
  // A unified response is decoded once in execute. That caller reuses the
  // result; callers handed the shared cached or deduplicated text parse it once.
  let decoded: { raw: string; data: unknown } | undefined
  const parseBody = (body: string): T => {
    if (!unified) return parseResponseBody<T>(body)
    if (decoded?.raw === body) return decoded.data as T
    return decodeQuery<T>(JSON.parse(body), unified)
  }

  const execute = async (signal?: AbortSignal): Promise<string> => {
    const res = await authenticatedFetch(`${API_BASE}${unified ? QUERY_ENDPOINT : path}`, {
      ...options,
      ...(unified ? { body: JSON.stringify(unified) } : {}),
      credentials: 'same-origin',
      headers,
      signal,
    }, {
      // Invalid credentials and an already-ended manual logout are expected 401s;
      // neither should be presented as an expired in-app session.
      ignoreUnauthorized: path === '/auth/login' || path === '/auth/logout',
      requestKey: method === 'GET' ? `api:${userId}:${tenant}:${path}` : undefined,
    })
    // Only the legacy grouping rejection warrants retrying once per app.
    if (path === '/rum/vitals' && res.status === 400 && res.headers.get('Content-Type')?.startsWith('text/plain')
      && await res.text() === 'group_by must be page_path') {
      throw new UnsupportedRumGrouping(safeApiErrorMessage(400))
    }
    if (!res.ok) throw await responseError(res)
    // Tolerate empty bodies (e.g. 204 No Content from DELETE endpoints).
    let raw: string
    try { raw = await res.text() }
    catch (error) {
      if (error instanceof Error) Object.defineProperty(error, 'apiBodyFailure', { value: true })
      throw error
    }
    try { if (unified) decoded = { raw, data: decodeQuery(JSON.parse(raw), unified) } }
    catch (error) {
      if (error instanceof Error) Object.defineProperty(error, 'apiDecodeFailure', { value: true })
      throw error
    }
    assertCurrentSession(generation)
    return raw
  }

  if (analytics) {
    const body = await analyticsRequestCoordinator.run({
      userId,
      tenant,
      method,
      route: path,
      variant,
      body: options?.body,
    }, signal => execute(signal), {
      signal: options?.signal ?? undefined,
      // Only caller-cancellable search surfaces opt into latest-request-wins.
      // Other views intentionally issue different queries to the same route in
      // parallel (for example, one request per correlated service).
      // PromQL and timeseries callers own cancellation. Independent chart
      // batches can share a signal and must not supersede one another.
      supersedeKey: options?.signal && workload !== 'dashboard' && path !== QUERY_ENDPOINT && path !== '/query/timeseries'
        ? analyticsSupersessionKey(path, method, options?.body)
        : undefined,
      ttlMs: path === QUERY_ENDPOINT ? 0 : workload === 'dashboard' ? 2_000 : 1_500,
      staleMs: path === QUERY_ENDPOINT ? 0 : workload === 'dashboard' ? 8_000 : 0,
    })
    assertCurrentSession(generation)
    return parseBody(body)
  }

  const operation = execute(options?.signal ?? undefined)
  if (requestKey) inFlightReads.set(requestKey, operation)
  try {
    const body = await operation
    assertCurrentSession(generation)
    // State mutations can affect more than their own resource, so clear every
    // analytics entry for this user after the server confirms success.
    if (invalidatesAnalytics && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      invalidateAnalyticsRequests({ userId })
    }
    return parseBody(body)
  } finally {
    if (requestKey && inFlightReads.get(requestKey) === operation) {
      inFlightReads.delete(requestKey)
    }
  }
}

const request = apiRequest

// Mirrors query-api's llm_gateway hint limits; an oversized list makes parse-promql reject the request.
export function promqlMetricHints(names: string[]): string[] {
  const hints: string[] = []
  let total = 0
  for (const name of names) {
    if (hints.length === 50) break
    if (name.length > 128 || total + name.length > 4096) continue
    hints.push(name)
    total += name.length
  }
  return hints
}

export function useApi() {
  const loading = ref(false)
  const error = ref<string | null>(null)

  function profileParams(params: ProfileQuery) {
    return new URLSearchParams(Object.entries(params).filter(([, value]) => value !== undefined && value !== '').map(([key, value]) => [key, key === 'from' || key === 'to' ? new Date(Number(value)).toISOString() : String(value)])).toString()
  }
  function queryProfiles(params: ProfileQuery, signal?: AbortSignal): Promise<ProfileResult> {
    return request(`/profiles?${profileParams(params)}`, { signal })
  }
  function profileSeries(params: ProfileQuery, signal?: AbortSignal): Promise<{ series: ProfileSeries[]; truncated: boolean }> {
    return request(`/profiles/series?${profileParams(params)}`, { signal })
  }

  async function getTrace(traceId: string): Promise<TraceResponse> {
    loading.value = true
    error.value = null
    try {
      return await request<TraceResponse>(`/traces/${encodePathSegment(traceId)}`)
    } catch (e: any) {
      if (e?.name !== 'AbortError') error.value = e.message
      throw e
    } finally {
      loading.value = false
    }
  }

  async function queryEvents(
    req: QueryRequest,
    workload?: Workload,
    signal?: AbortSignal,
  ): Promise<{ rows: RushEvent[]; total: number; next_cursor?: string }> {
    loading.value = true
    error.value = null
    try {
      return await request(`/query`, {
        method: 'POST',
        headers: workloadHeaders(workload),
        body: JSON.stringify(req),
        signal,
      })
    } catch (e: any) {
      if (e?.name !== 'AbortError') error.value = e.message
      throw e
    } finally {
      loading.value = false
    }
  }

  async function queryExplore<T extends RushEvent | LogRecord>(
    req: ExploreSearchRequest,
    signal?: AbortSignal,
  ): Promise<ExploreSearchResponse<T>> {
    loading.value = true
    error.value = null
    try {
      return await request('/explore/search', {
        method: 'POST',
        body: JSON.stringify(req),
        signal,
      })
    } catch (e: any) {
      // A superseded Explore search is expected and should not replace current
      // rows with an error banner.
      if (e?.name !== 'AbortError') error.value = e.message
      throw e
    } finally {
      loading.value = false
    }
  }

  async function queryCount(
    req: Omit<QueryRequest, 'group_by' | 'aggregation' | 'limit' | 'offset'> & {
      interval?: string
    },
    workload?: Workload,
    signal?: AbortSignal,
  ): Promise<CountBucket[]> {
    loading.value = true
    error.value = null
    try {
      return await request(`/query/count`, {
        method: 'POST',
        headers: workloadHeaders(workload),
        body: JSON.stringify(req),
        signal,
      })
    } catch (e: any) {
      if (e?.name !== 'AbortError') error.value = e.message
      throw e
    } finally {
      loading.value = false
    }
  }

  async function getServices(): Promise<{ services: ServiceEntry[] }> {
    loading.value = true
    error.value = null
    try {
      return await request(`/services`)
    } catch (e: any) {
      if (e?.name !== 'AbortError') error.value = e.message
      throw e
    } finally {
      loading.value = false
    }
  }

  async function suggestValues(
    field: string,
    prefix?: string
  ): Promise<string[]> {
    const params = prefix ? `?prefix=${encodeURIComponent(prefix)}` : ''
    return await request(`/suggest/${encodePathSegment(field)}${params}`)
  }

  async function suggestLogValues(data: { field: string; prefix: string; filters: Filter[]; time_range: { from: string; to: string } }): Promise<string[]> {
    // Read-only autocomplete lookup; POST only because filters go in the body.
    return await request('/logs/suggest', { method: 'POST', body: JSON.stringify(data), invalidatesAnalytics: false })
  }

  async function queryGroup(req: QueryRequest, workload?: Workload, signal?: AbortSignal): Promise<GroupResponse> {
    const raw = await request<{ groups: Array<Record<string, unknown>> }>(`/query/group`, {
      method: 'POST',
      headers: workloadHeaders(workload),
      body: JSON.stringify(req),
      signal,
    })
    // The backend keys each group row by the grouped FIELD NAME (to support
    // multi-group-by), e.g. { service_name: "gateway", count: 123 }. Normalize
    // to the GroupResult { key, count } shape every consumer expects (facet
    // counts, BreakdownPanel) — reading `.key` off the raw row is undefined.
    const field = req.group_by?.[0] ?? 'key'
    const groups = (raw.groups ?? []).map((g) => ({
      key: String(g[field] ?? g.key ?? ''),
      count: typeof g.count === 'number' ? g.count : Number(g.count) || 0,
    }))
    return {
      field,
      groups,
      total: groups.reduce((sum, g) => sum + g.count, 0),
    }
  }

  async function queryTimeseries(req: {
    time_range: { from: string; to: string }
    filters: (Filter | { field: 'service_name'; op: 'IN'; value: string[] })[]
    interval?: string
    group_by?: string
    search?: string
    include_heatmap?: boolean
  }, workload?: Workload, signal?: AbortSignal): Promise<TimeseriesResponse> {
    return await request(`/query/timeseries`, {
      method: 'POST',
      headers: workloadHeaders(workload),
      body: JSON.stringify(req),
      signal,
    })
  }

  // Investigation responses are streamed as SSE, so they cannot use request(),
  // which consumes JSON bodies. Keep the transport here so this data-bearing
  // endpoint cannot accidentally omit the active tenant scope.
  async function openInvestigationStream(body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
    const { activeTenant } = useTenant()
    return await authenticatedFetch(`${API_BASE}/investigate`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-Rush-Tenant': activeTenant.value,
      },
      body: JSON.stringify(body),
      signal,
    })
  }

  // ── Dashboard API ──

  // Notebook writes change no telemetry, so they leave cached and in-flight
  // analytics queries (including other notebook cells' searches) alone.
  async function listNotebooks(): Promise<{ notebooks: Notebook[] }> {
    return await request('/notebooks')
  }

  async function getNotebook(id: string, signal?: AbortSignal): Promise<NotebookWithCells> {
    return await request(`/notebooks/${encodePathSegment(id)}`, { signal })
  }

  async function createNotebook(data: {
    name: string; description?: string; visibility?: Notebook['visibility']
    incident_start: string; incident_end?: string; tags?: string[]
  }): Promise<NotebookWithCells> {
    return await request('/notebooks', { method: 'POST', invalidatesAnalytics: false, body: JSON.stringify(data) })
  }

  /** `updated_at` is the copy the caller loaded; a newer saved copy fails with status 409. */
  async function updateNotebook(id: string, data: Partial<Pick<Notebook,
    'name' | 'description' | 'visibility' | 'status' | 'incident_start' | 'incident_end' | 'tags'>> & { updated_at: string }): Promise<Notebook> {
    return await request(`/notebooks/${encodePathSegment(id)}`, { method: 'PUT', invalidatesAnalytics: false, body: JSON.stringify(data) })
  }

  async function deleteNotebook(id: string): Promise<void> {
    await request(`/notebooks/${encodePathSegment(id)}`, { method: 'DELETE', invalidatesAnalytics: false })
  }

  async function createNotebookCell(notebookId: string, data: Partial<Pick<NotebookCell,
    'title' | 'body' | 'query_config' | 'time' | 'display_config' | 'position'>> & { cell_type: NotebookCellType }): Promise<NotebookCell> {
    return await request(`/notebooks/${encodePathSegment(notebookId)}/cells`, { method: 'POST', invalidatesAnalytics: false, body: JSON.stringify(data) })
  }

  /** `updated_at` is the copy the caller loaded; a newer saved copy fails with status 409. */
  async function updateNotebookCell(notebookId: string, cellId: string, data: Partial<Pick<NotebookCell,
    'title' | 'body' | 'query_config' | 'time' | 'display_config'>> & { updated_at: string }): Promise<NotebookCell> {
    return await request(`/notebooks/${encodePathSegment(notebookId)}/cells/${encodePathSegment(cellId)}`, { method: 'PUT', invalidatesAnalytics: false, body: JSON.stringify(data) })
  }

  async function deleteNotebookCell(notebookId: string, cellId: string): Promise<void> {
    await request(`/notebooks/${encodePathSegment(notebookId)}/cells/${encodePathSegment(cellId)}`, { method: 'DELETE', invalidatesAnalytics: false })
  }

  async function reorderNotebookCells(notebookId: string, cellIds: string[]): Promise<{ cells: NotebookCell[] }> {
    return await request(`/notebooks/${encodePathSegment(notebookId)}/cells/reorder`, { method: 'POST', invalidatesAnalytics: false, body: JSON.stringify({ cell_ids: cellIds }) })
  }

  async function listDashboards(): Promise<{ dashboards: Dashboard[] }> {
    return await request('/dashboards')
  }

  async function getDashboard(id: string, signal?: AbortSignal): Promise<DashboardWithWidgets> {
    return await request(`/dashboards/${encodePathSegment(id)}`, { signal })
  }

  async function createDashboard(data: {
    defaults?: DashboardDefaults
    name: string; description?: string; visibility?: string; tags?: string[]; variables?: DashboardVariable[]
  }): Promise<Dashboard> {
    return await request('/dashboards', {
      method: 'POST',
      body: JSON.stringify(data),
    })
  }

  async function updateDashboard(id: string, data: {
    defaults?: DashboardDefaults
    name: string; description?: string; visibility?: string; tags?: string[]; variables?: DashboardVariable[]
  }): Promise<Dashboard> {
    return await request(`/dashboards/${encodePathSegment(id)}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    })
  }

  async function deleteDashboard(id: string): Promise<void> {
    await request(`/dashboards/${encodePathSegment(id)}`, { method: 'DELETE' })
  }

  async function exportDashboard(id: string): Promise<DashboardExport> {
    return await request(`/dashboards/${encodePathSegment(id)}/export`)
  }

  async function listDashboardVersions(id: string): Promise<{ versions: DashboardVersionSummary[] }> {
    return await request(`/dashboards/${encodePathSegment(id)}/versions`)
  }

  async function getDashboardVersion(id: string, versionId: string): Promise<DashboardVersion> {
    return await request(`/dashboards/${encodePathSegment(id)}/versions/${encodePathSegment(versionId)}`)
  }

  async function restoreDashboardVersion(id: string, versionId: string): Promise<DashboardWithWidgets> {
    return await request(`/dashboards/${encodePathSegment(id)}/versions/${encodePathSegment(versionId)}/restore`, {
      method: 'POST',
    })
  }

  async function importDashboard(data: DashboardExport): Promise<Dashboard> {
    return await request('/dashboards/import', {
      method: 'POST',
      body: JSON.stringify(data),
    })
  }

  async function listDashboardTemplates(): Promise<{ templates: DashboardTemplate[] }> {
    return await request('/dashboard-templates')
  }

  async function createFromTemplate(templateId: string, name: string): Promise<Dashboard> {
    return await request(`/dashboard-templates/${encodePathSegment(templateId)}/create`, {
      method: 'POST',
      body: JSON.stringify({ name }),
    })
  }

  async function createWidget(dashId: string, data: Partial<Widget>): Promise<Widget> {
    return await request(`/dashboards/${encodePathSegment(dashId)}/widgets`, {
      method: 'POST',
      body: JSON.stringify(data),
    })
  }

  async function updateWidget(dashId: string, wid: string, data: Partial<Widget>): Promise<Widget> {
    return await request(`/dashboards/${encodePathSegment(dashId)}/widgets/${encodePathSegment(wid)}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    })
  }

  async function deleteWidget(dashId: string, wid: string): Promise<void> {
    await request(`/dashboards/${encodePathSegment(dashId)}/widgets/${encodePathSegment(wid)}`, { method: 'DELETE' })
  }

  // ── Alert & Channel API ──

  async function listChannels(): Promise<{ channels: NotificationChannel[] }> {
    return await request('/channels')
  }

  async function createChannel(data: { name: string; channel_type: string; config: Record<string, unknown> }): Promise<NotificationChannel> {
    return await request('/channels', {
      method: 'POST',
      body: JSON.stringify(data),
    })
  }

  async function updateChannel(id: string, data: { name: string; config: Record<string, unknown>; enabled: boolean }): Promise<NotificationChannel> {
    return await request(`/channels/${encodePathSegment(id)}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    })
  }

  async function deleteChannel(id: string): Promise<void> {
    await request(`/channels/${encodePathSegment(id)}`, { method: 'DELETE' })
  }

  async function testChannel(id: string): Promise<{ ok: boolean; message: string }> {
    return await request(`/channels/${encodePathSegment(id)}/test`, {
      method: 'POST',
    })
  }

  async function notifyChannel(id: string, payload: Record<string, unknown>): Promise<void> {
    await request(`/channels/${encodePathSegment(id)}/notify`, {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  }

  async function listNotificationLog(): Promise<{ entries: NotificationLogEntry[] }> {
    return await request('/notifications/log')
  }

  async function listAlertRoutes(): Promise<{ routes: AlertRoute[] }> {
    return await request('/alert-routes')
  }

  async function createAlertRoute(data: AlertRouteInput): Promise<AlertRoute> {
    return await request('/alert-routes', {
      method: 'POST',
      body: JSON.stringify(data),
    })
  }

  async function updateAlertRoute(id: string, data: AlertRouteInput): Promise<AlertRoute> {
    return await request(`/alert-routes/${encodePathSegment(id)}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    })
  }

  async function deleteAlertRoute(id: string): Promise<void> {
    await request(`/alert-routes/${encodePathSegment(id)}`, { method: 'DELETE' })
  }

  // Legacy alert-rules API removed — Monitors (listMonitors/…) is the single
  // alerting system. Notification channels live below and are still shared.

  // ── Maintenance Windows ──

  async function listMaintenanceWindows(): Promise<{ windows: MaintenanceWindow[] }> {
    return await request('/maintenance-windows')
  }

  async function createMaintenanceWindow(data: CreateMaintenanceWindowRequest): Promise<MaintenanceWindow> {
    return await request('/maintenance-windows', { method: 'POST', body: JSON.stringify(data) })
  }

  async function deleteMaintenanceWindow(id: string): Promise<void> {
    await request(`/maintenance-windows/${encodePathSegment(id)}`, { method: 'DELETE' })
  }

  // ── Trace Funnels ──

  async function listFunnels(): Promise<{ funnels: Funnel[] }> {
    return await request('/funnels')
  }

  async function createFunnel(data: { name: string; steps: FunnelStep[] }): Promise<{ id: string; ok: boolean }> {
    return await request('/funnels', { method: 'POST', body: JSON.stringify(data) })
  }

  async function updateFunnel(id: string, data: { name: string; steps: FunnelStep[] }): Promise<Funnel> {
    return await request(`/funnels/${encodePathSegment(id)}`, { method: 'PUT', body: JSON.stringify(data) })
  }

  async function deleteFunnel(id: string): Promise<void> {
    await request(`/funnels/${encodePathSegment(id)}`, { method: 'DELETE' })
  }

  async function runFunnel(id: string, from: string, to: string, signal?: AbortSignal): Promise<FunnelResult> {
    return await request(`/funnels/${encodePathSegment(id)}/run`, { method: 'POST', body: JSON.stringify({ from, to }), signal })
  }

  async function funnelTraces(id: string, list: 'traces' | 'drop-offs', query: FunnelTraceQuery, step: number, cursor: string | null, signal: AbortSignal) {
    return request<{ rows: FunnelEntrySpan[]; next_cursor: string | null }>(`/funnels/${encodePathSegment(id)}/${list}`, {
      method: 'POST', body: JSON.stringify({ query, step, cursor }), signal,
    })
  }

  // ── SLO API ──

  async function listSlos(signal?: AbortSignal): Promise<{ slos: Slo[] }> {
    return await request('/slos', { signal })
  }

  async function createSlo(data: Record<string, unknown>): Promise<Slo> {
    return await request('/slos', {
      method: 'POST',
      body: JSON.stringify(data),
    })
  }

  async function getSlo(id: string, signal?: AbortSignal): Promise<{ slo: Slo; events: SloEvent[] }> {
    return await request(`/slos/${encodePathSegment(id)}`, { signal })
  }

  async function updateSlo(id: string, data: Record<string, unknown>): Promise<Slo> {
    return await request(`/slos/${encodePathSegment(id)}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    })
  }

  async function replaceSloMaintenanceExclusions(id: string, revision: number, windows: SloMaintenanceWindow[]): Promise<Slo> {
    return await request(`/slos/${encodePathSegment(id)}/maintenance-exclusions`, {
      method: 'PUT',
      body: JSON.stringify({ revision, windows }),
    })
  }

  async function deleteSlo(id: string): Promise<void> {
    await request(`/slos/${encodePathSegment(id)}`, { method: 'DELETE' })
  }

  async function listSloEvents(id: string): Promise<{ events: SloEvent[] }> {
    return await request(`/slos/${encodePathSegment(id)}/events`)
  }

  // ── Service Graph API ──

  async function serviceGraph(minutes?: number, signal?: AbortSignal): Promise<ServiceGraph> {
    const qs = minutes ? `?minutes=${minutes}` : ''
    return await request(`/services/graph${qs}`, { signal })
  }

  async function serviceTagBreakdown(service: string, dimension: ServiceTagDimension, range: { from: string; to: string }, signal: AbortSignal): Promise<ServiceTagBreakdown> {
    const qs = new URLSearchParams({ service, dimension, ...range })
    return await request(`/services/tag-breakdown?${qs}`, { signal })
  }

  async function serviceSignals(service: string): Promise<ServiceSignals> {
    return await request(`/services/signals?${new URLSearchParams({ service })}`)
  }

  async function serviceOverview(service: string, minutes: number, interval: string, signal: AbortSignal): Promise<ServiceOverview> {
    const qs = new URLSearchParams({ service, minutes: String(minutes), interval })
    return await request(`/services/overview?${qs}`, { signal })
  }

  async function serviceEndpoints(service: string, minutes?: number, mode?: string): Promise<EndpointsResponse> {
    const qs = new URLSearchParams({ service })
    if (minutes) qs.set('minutes', String(minutes))
    if (mode) qs.set('mode', mode)
    return await request(`/services/endpoints?${qs.toString()}`)
  }

  async function serviceErrors(service: string, minutes?: number, mode?: string): Promise<ServiceErrorsResponse> {
    const qs = new URLSearchParams({ service })
    if (minutes) qs.set('minutes', String(minutes))
    if (mode) qs.set('mode', mode)
    return await request(`/services/errors?${qs.toString()}`)
  }

  // ── Deploy API ──

  async function listDeploys(params?: { service_name?: string; from?: string; to?: string }): Promise<{ deploys: DeployMarker[] }> {
    const qs = new URLSearchParams()
    if (params?.service_name) qs.set('service_name', params.service_name)
    if (params?.from) qs.set('from', params.from)
    if (params?.to) qs.set('to', params.to)
    const query = qs.toString()
    return await request(`/deploys${query ? '?' + query : ''}`)
  }

  async function createDeploy(data: Record<string, unknown>): Promise<{ id: string }> {
    return await request('/deploys', {
      method: 'POST',
      body: JSON.stringify(data),
    })
  }

  // ── API Key API ──

  async function listApiKeys(): Promise<{ keys: ApiKey[] }> {
    return await request('/api-keys')
  }

  async function createApiKey(data: {
    name: string
    key_type: 'query' | 'ingest' | 'rum'
    /** Query keys only. */
    role?: ApiKeyRole
    /** RUM keys only: exact browser origins (scheme://host[:port]). */
    allowed_origins?: string[]
    /** Query keys only: allow SRE-agent investigations and natural-language search. */
    agent?: boolean
    signals: string[]
    rate_limit_per_minute: number
    source_cidrs: string[]
  }): Promise<ApiKeyCreated> {
    return await request('/api-keys', {
      method: 'POST',
      body: JSON.stringify(data),
    })
  }

  async function deleteApiKey(id: string): Promise<void> {
    await request(`/api-keys/${encodePathSegment(id)}`, { method: 'DELETE' })
  }

  // ── Service Link API ──

  async function listServiceLinks(): Promise<{ links: ServiceLink[] }> {
    return await request('/service-links')
  }

  async function createServiceLink(data: {
    service_name: string
    github_repo: string
    default_branch?: string
    root_path?: string
  }): Promise<ServiceLink> {
    return await request('/service-links', {
      method: 'POST',
      body: JSON.stringify(data),
    })
  }

  async function deleteServiceLink(serviceName: string): Promise<void> {
    await request(`/service-links/${encodePathSegment(serviceName)}`, { method: 'DELETE' })
  }

  // ── Log API ──

  async function getLogViews(): Promise<{ views: LogView[] }> {
    return await request('/settings/log-views')
  }

  async function saveLogViews(views: LogView[], scope: 'tenant' | 'personal' = 'tenant'): Promise<{ views: LogView[] }> {
    // Ownership and tenant are resolved from the session and X-Rush-Tenant, not the payload.
    const definitions = views.map(({ id, name, filters, columns }) => ({ id, name, filters, columns }))
    return await request(`/settings/log-views?scope=${scope}`, { method: 'PUT', body: JSON.stringify({ views: definitions }) })
  }

  // ── Saved queries ──

  async function listSavedQueries(): Promise<{ saved_queries: ApiSavedQuery[]; groups?: SavedQueryGroup[] }> {
    return await request('/saved-queries')
  }

  async function getSavedQuery(id: string): Promise<ApiSavedQuery> {
    return await request(`/saved-queries/${encodePathSegment(id)}`)
  }

  async function createSavedQuery(input: SavedQueryInput): Promise<ApiSavedQuery> {
    return await request('/saved-queries', { method: 'POST', body: JSON.stringify(input) })
  }

  async function updateSavedQuery(id: string, input: SavedQueryInput): Promise<ApiSavedQuery> {
    return await request(`/saved-queries/${encodePathSegment(id)}`, { method: 'PUT', body: JSON.stringify(input) })
  }

  async function deleteSavedQuery(id: string): Promise<void> {
    await request(`/saved-queries/${encodePathSegment(id)}`, { method: 'DELETE' })
  }

  async function queryLogs(req: {
    time_range: { from: string; to: string }
    filters: Filter[]
    limit?: number
    offset?: number
    cursor?: string
    search?: string
    slim?: boolean
    display_fields?: string[]
  }, workload?: Workload, signal?: AbortSignal): Promise<{ rows: LogRecord[]; total: number; has_more: boolean; next_cursor?: string }> {
    loading.value = true
    error.value = null
    try {
      return await request('/logs', {
        method: 'POST',
        headers: workloadHeaders(workload),
        body: JSON.stringify(req),
        signal,
      })
    } catch (e: any) {
      if (e?.name !== 'AbortError') error.value = e.message
      throw e
    } finally {
      loading.value = false
    }
  }

  async function getLogContext(req: {
    time_range: { from: string; to: string }
    filters: Filter[]
    search?: string
    anchor: {
      timestamp_ns: string
      service_name?: string
      trace_id?: string
      span_id?: string
      body?: string
    }
    before?: number
    after?: number
  }): Promise<{ rows: LogRecord[] }> {
    return await request('/logs/context', {
      method: 'POST',
      body: JSON.stringify(req),
    })
  }

  async function getLogDetail(row: LogRecord): Promise<LogRecord> {
    if (row.TimestampNs === undefined || row.BlockNumber === undefined || row.BlockOffset === undefined || row.BodyHash === undefined) {
      throw new Error('log detail locator is missing')
    }
    return await request('/logs/detail', {
      method: 'POST',
      body: JSON.stringify({
        timestamp_ns: row.TimestampNs,
        block_number: row.BlockNumber,
        block_offset: row.BlockOffset,
        body_hash: row.BodyHash,
        service_name: row.ServiceName,
        severity_text: row.SeverityText,
        trace_id: row.TraceId,
        span_id: row.SpanId,
      }),
    })
  }

  async function groupLogs(req: {
    time_range: { from: string; to: string }
    filters: Filter[]
    group_by: string[]
    limit?: number
    search?: string
  }, workload?: Workload, signal?: AbortSignal): Promise<GroupResponse> {
    const raw = await request<{ groups: Array<Record<string, unknown>> }>(`/logs/group`, {
      method: 'POST',
      headers: workloadHeaders(workload),
      body: JSON.stringify(req),
      signal,
    })
    const field = req.group_by?.[0] ?? 'key'
    const groups = (raw.groups ?? []).map((g) => ({
      key: String(g[field] ?? g.key ?? ''),
      count: typeof g.count === 'number' ? g.count : Number(g.count) || 0,
    }))
    return {
      field,
      groups,
      total: groups.reduce((sum, g) => sum + g.count, 0),
    }
  }

  async function logPatterns(req: { time_range: { from: string; to: string }; filters: Filter[]; limit: number }, workload: Workload = 'dashboard', signal?: AbortSignal) {
    return request<{ patterns: import('../types').LogPattern[]; total: number }>('/logs/patterns', {
      method: 'POST', headers: workloadHeaders(workload), body: JSON.stringify(req), signal,
      invalidatesAnalytics: false,
    })
  }

  async function scatterPoints(req: { source: 'logs' | 'spans'; time_range: { from: string; to: string }; filters: Filter[]; x_field: string; y_field: string; limit: number }, workload: Workload = 'dashboard', signal?: AbortSignal) {
    return request<{ points: import('../types').ScatterPoint[]; truncated: boolean }>('/query/scatter', {
      method: 'POST', headers: workloadHeaders(workload), body: JSON.stringify(req), signal,
      invalidatesAnalytics: false,
    })
  }

  async function getLogHistogram(req: {
    time_range: { from: string; to: string }
    filters?: Filter[]
    search?: string
  }): Promise<{ interval_secs: number; buckets: Array<{ ts: number; count: number }> }> {
    return await request('/logs/histogram', {
      method: 'POST',
      body: JSON.stringify(req),
    })
  }

  async function countLogs(req: {
    time_range: { from: string; to: string }
    filters: Filter[]
    interval?: string
    search?: string
  }, workload?: Workload, signal?: AbortSignal): Promise<CountBucket[]> {
    loading.value = true
    error.value = null
    try {
      return await request('/logs/count', {
        method: 'POST',
        headers: workloadHeaders(workload),
        body: JSON.stringify(req),
        signal,
      })
    } catch (e: any) {
      if (e?.name !== 'AbortError') error.value = e.message
      throw e
    } finally {
      loading.value = false
    }
  }

  // ── Stats API ──

  /** Process-global Prometheus self-metrics for the admin capacity view. */
  async function getSystemMetrics(signal?: AbortSignal): Promise<string> {
    const { activeTenant } = useTenant()
    const res = await authenticatedFetch(`${API_BASE}/system/metrics`, {
      credentials: 'same-origin',
      headers: {
        Accept: 'text/plain',
        'X-Rush-Tenant': activeTenant.value,
      },
      signal,
    }, { requestKey: `system-metrics:${activeTenant.value}` })
    if (!res.ok) throw await responseError(res)
    return await res.text()
  }

  async function getStats(req: {
    time_range?: { from: string; to: string }
  }, signal?: AbortSignal): Promise<StatsResponse> {
    return await request('/stats', {
      method: 'POST',
      body: JSON.stringify(req),
      signal,
    })
  }

  /** Durable ingest-buffer depth + backend (admin-only). */
  async function getIngestBuffer(signal?: AbortSignal): Promise<{ backend: string; pending_bytes: number; pending_count: number; max_bytes: number; used_pct: number; oldest_age_secs: number; committed_total: number }> {
    return await request('/ingest/buffer', { signal })
  }

  /** Per-partition tiered-storage view: local vs object store + move/delete timing (admin-only). */
  async function getStoragePartitions(): Promise<PartitionStorageResponse> {
    return await request('/stats/partitions')
  }

  // ── Usage API ──

  function getTelemetryQuality(minutes: number, signal?: AbortSignal): Promise<QualityResponse> {
    return request(`/telemetry-quality?${new URLSearchParams({ minutes: String(minutes) })}`, { signal })
  }

  function getNoiseWaste(minutes: number, signal?: AbortSignal): Promise<WasteResponse> {
    return request(`/noise-waste?${new URLSearchParams({ minutes: String(minutes) })}`, { signal })
  }

  async function getUsage(params?: {
    signal_type?: string
    days?: number
    limit?: number
    global?: boolean
    tenant_id?: string
  }): Promise<UsageResponse> {
    const qs = new URLSearchParams()
    if (params?.signal_type) qs.set('signal_type', params.signal_type)
    if (params?.days) qs.set('days', String(params.days))
    if (params?.limit) qs.set('limit', String(params.limit))
    if (params?.global) qs.set('global', 'true')
    if (params?.tenant_id) qs.set('tenant_id', params.tenant_id)
    const query = qs.toString()
    return await request(`/usage${query ? '?' + query : ''}`)
  }

  async function getLabelBreakdown(metric: string, params?: {
    global?: boolean
    tenant_id?: string
  }): Promise<LabelBreakdownResponse> {
    const qs = new URLSearchParams()
    if (params?.global) qs.set('global', 'true')
    if (params?.tenant_id) qs.set('tenant_id', params.tenant_id)
    const query = qs.toString()
    return await request(`/usage/cardinality/${encodePathSegment(metric)}${query ? '?' + query : ''}`)
  }

  // ── Usage Metering API (per-tenant ingest volume) ──

  async function getUsageMeteringSummary(params?: {
    from?: string
    to?: string
    global?: boolean
    tenant_id?: string
  }): Promise<UsageMeteringSummary> {
    const qs = new URLSearchParams()
    if (params?.from) qs.set('from', params.from)
    if (params?.to) qs.set('to', params.to)
    if (params?.global) qs.set('global', 'true')
    if (params?.tenant_id) qs.set('tenant_id', params.tenant_id)
    const query = qs.toString()
    return await request(`/usage/summary${query ? '?' + query : ''}`)
  }

  async function getUsageMeteringBreakdown(params?: {
    from?: string
    to?: string
    interval?: string
    signal?: string
    global?: boolean
    tenant_id?: string
  }): Promise<UsageMeteringBreakdown> {
    const qs = new URLSearchParams()
    if (params?.from) qs.set('from', params.from)
    if (params?.to) qs.set('to', params.to)
    if (params?.interval) qs.set('interval', params.interval)
    if (params?.signal) qs.set('signal', params.signal)
    if (params?.global) qs.set('global', 'true')
    if (params?.tenant_id) qs.set('tenant_id', params.tenant_id)
    const query = qs.toString()
    return await request(`/usage/breakdown${query ? '?' + query : ''}`)
  }

  async function getUsageMeteringTenantBreakdown(params?: {
    from?: string
    to?: string
    interval?: string
  }): Promise<UsageMeteringTenantBreakdown> {
    const qs = new URLSearchParams()
    if (params?.from) qs.set('from', params.from)
    if (params?.to) qs.set('to', params.to)
    if (params?.interval) qs.set('interval', params.interval)
    const query = qs.toString()
    return await request(`/usage/tenant-breakdown${query ? '?' + query : ''}`)
  }

  async function getUsageMeteringTenants(params?: {
    from?: string
    to?: string
    sort_by?: string
    limit?: number
  }): Promise<UsageMeteringTenantsResponse> {
    const qs = new URLSearchParams()
    if (params?.from) qs.set('from', params.from)
    if (params?.to) qs.set('to', params.to)
    if (params?.sort_by) qs.set('sort_by', params.sort_by)
    if (params?.limit) qs.set('limit', String(params.limit))
    const query = qs.toString()
    return await request(`/usage/tenants${query ? '?' + query : ''}`)
  }

  // ── Anomaly Rule API ──

  async function listAnomalyRules(signal?: AbortSignal): Promise<{ rules: AnomalyRule[] }> {
    return await request('/anomaly-rules', { signal })
  }

  async function createAnomalyRule(data: Record<string, unknown>): Promise<AnomalyRule> {
    return await request('/anomaly-rules', {
      method: 'POST',
      body: JSON.stringify(data),
    })
  }

  async function getAnomalyRule(id: string): Promise<{ rule: AnomalyRule; events: AnomalyEvent[] }> {
    return await request(`/anomaly-rules/${encodePathSegment(id)}`)
  }

  async function updateAnomalyRule(id: string, data: Record<string, unknown>): Promise<AnomalyRule> {
    return await request(`/anomaly-rules/${encodePathSegment(id)}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    })
  }

  async function deleteAnomalyRule(id: string): Promise<void> {
    await request(`/anomaly-rules/${encodePathSegment(id)}`, { method: 'DELETE' })
  }

  async function listAllAnomalyEvents(): Promise<{ events: AnomalyEventWithRule[] }> {
    return await request('/anomaly-events')
  }

  async function getAnomalyEvent(eventId: string): Promise<AnomalyEvent> {
    return await request(`/anomaly-events/${encodePathSegment(eventId)}`)
  }

  async function getEventCorrelations(eventId: string): Promise<CorrelationResponse> {
    return await request(`/anomaly-events/${encodePathSegment(eventId)}/correlations`)
  }

  async function getEventEvidence(eventId: string, services: string[]): Promise<AnomalyEventEvidence> {
    return await request(`/anomaly-events/${encodePathSegment(eventId)}/evidence`, {
      method: 'POST',
      body: JSON.stringify({ services }),
    })
  }

  async function analyzeAnomalyEvent(eventId: string, additionalContext?: string): Promise<AIAnalysisResponse> {
    return await request(`/anomaly-events/${encodePathSegment(eventId)}/analyze`, {
      method: 'POST',
      body: JSON.stringify({ additional_context: additionalContext || '' }),
    })
  }

  // ── RUM API ──

  async function rumApps(): Promise<{ apps: RumAppEntry[] }> {
    return await request('/rum/apps')
  }

  async function queryRumEvents(req: {
    time_range: { from: string; to: string }
    filters: Filter[]
    limit?: number
    offset?: number
  }): Promise<{ rows: RumRecord[]; total: number }> {
    return await request('/rum/query', {
      method: 'POST',
      body: JSON.stringify(req),
    })
  }

  type RumWindow = { app_name: string; time_range: { from: string; to: string }; filters?: Filter[] }
  const post = (body: unknown) => ({ method: 'POST', body: JSON.stringify(body) })

  function rumVitals(req: {
    time_range: { from: string; to: string }
    filters: Filter[]
  }, signal?: AbortSignal): Promise<{ vitals: RumVitalsSummary[] }> {
    return request('/rum/vitals', { ...post(req), signal })
  }

  function rumPages(req: {
    time_range: { from: string; to: string }
    filters: Filter[]
    limit?: number
  }, signal?: AbortSignal): Promise<{ pages: RumPageStats[] }> {
    return request('/rum/pages', { ...post(req), signal })
  }

  function rumErrors(req: {
    app_name?: string
    time_range: { from: string; to: string }
    filters: Filter[]
    status?: RumIssueStatus | 'all'
    limit?: number
  }, signal?: AbortSignal): Promise<{ errors: RumIssue[] }> {
    return request('/rum/errors', { ...post(req), signal })
  }

  function rumSessions(req: RumSessionsRequest, signal?: AbortSignal): Promise<{ sessions: RumSessionSummary[]; total?: number }> {
    return request('/rum/sessions', { ...post(req), signal })
  }

  function rumSummary(req: RumWindow, signal?: AbortSignal): Promise<RumSummary> {
    return request('/rum/summary', { ...post(req), signal })
  }

  let supportsAppOverview = true
  async function rumAppOverview(appName: string, timeRange: RumWindow['time_range'], signal: AbortSignal): Promise<RumAppOverview> {
    if (supportsAppOverview) {
      try {
        return await request('/rum/overview', { ...post({ app_name: appName, time_range: timeRange }), signal })
      } catch (error) {
        const status = (error as { status?: number } | null)?.status
        // Only a missing route warrants five separate reads on older servers.
        if (signal.aborted || (status !== 404 && status !== 405)) throw error
        supportsAppOverview = false
      }
    }

    const req = { time_range: timeRange, filters: [{ field: 'AppName', op: '=', value: appName }] }
    const scoped = { ...req, app_name: appName }
    const [summary, vitals, pages, errors, sessions] = await Promise.all([
      rumSummary(scoped, signal).catch(() => null),
      rumVitals(req, signal).then(res => res.vitals).catch(() => null),
      rumPages({ ...req, limit: 20 }, signal).then(res => res.pages).catch(() => null),
      rumErrors({ ...scoped, limit: 10 }, signal).then(res => res.errors).catch(() => null),
      rumSessions({ ...scoped, limit: 20 }, signal).then(res => res.sessions).catch(() => null),
    ])
    const partial = [summary, vitals, pages, errors, sessions].includes(null)
    return { summary, vitals, pages, errors, sessions, meta: { partial } }
  }

  function rumAnalyticsBatch(req: RumWindow & {
    dimensions: RumBreakdownDimension[]
    breakdown_limit: number
    percentile: 75 | 90 | 99
  }, signal: AbortSignal): Promise<RumAnalyticsBatch> {
    return request('/rum/analytics/batch', { ...post(req), signal })
  }

  function rumAnalyticsOverview(req: RumWindow): Promise<{ current: RumAnalyticsTotals; previous: RumAnalyticsTotals }> {
    return request('/rum/analytics/overview', post(req))
  }

  function rumBreakdown(req: RumWindow & { dimension: RumBreakdownDimension; limit?: number }): Promise<{ rows: RumBreakdownRow[] }> {
    return request('/rum/analytics/breakdown', post(req))
  }

  function rumAppVitals(timeRange: RumWindow['time_range'], signal: AbortSignal): Promise<{ vitals: RumAppVitalRow[] }> {
    return request('/rum/vitals', { ...post({ time_range: timeRange, filters: [], group_by: 'app_name' }), signal })
  }

  function rumPageVitals(req: RumWindow & { percentile: 75 | 90 | 99 }): Promise<{ vitals: RumPageVitalRow[] }> {
    return request('/rum/vitals', post({ ...req, filters: req.filters ?? [], group_by: 'page_path' }))
  }

  function rumPageBackend(req: { app_name: string; page_path: string; time_range: { from: string; to: string } }): Promise<{ endpoints: RumPageBackendEndpoint[] }> {
    return request('/rum/page-backend', post(req))
  }

  function rumHeatmap(req: { app_name: string; page_path: string; time_range: { from: string; to: string }; viewport_min?: number; viewport_max?: number }): Promise<RumHeatmap> {
    return request('/rum/heatmap', post(req))
  }

  function rumSessionTraces(id: string): Promise<{ traces: RumSessionTrace[] }> {
    return request(`/rum/session/${encodePathSegment(id)}/traces`)
  }

  function rumTraceSession(traceId: string): Promise<RumTraceSession> {
    return request(`/rum/trace/${encodePathSegment(traceId)}/session`)
  }

  function rumErrorDetail(fingerprint: string, appName: string): Promise<RumIssueDetail> {
    return request(`/rum/errors/${encodePathSegment(fingerprint)}?${new URLSearchParams({ app_name: appName })}`)
  }

  function setRumErrorStatus(fingerprint: string, appName: string, status: RumIssueStatus): Promise<unknown> {
    return request(`/rum/errors/${encodePathSegment(fingerprint)}/status`, { method: 'POST', body: JSON.stringify({ app_name: appName, status }) })
  }

  function rumReplay(sessionId: string): Promise<{ events?: unknown[] }> {
    return request(`/rum/replay/${encodePathSegment(sessionId)}`)
  }

  async function deleteRumReplay(sessionId: string): Promise<void> {
    await request(`/rum/replay/${encodePathSegment(sessionId)}`, { method: 'DELETE' })
  }

  function getRumConfig(appName: string): Promise<RumRemoteConfig> {
    return request(`/rum/config/${encodePathSegment(appName)}`)
  }

  function setRumConfig(appName: string, config: RumRemoteConfig): Promise<RumRemoteConfig> {
    return request(`/rum/config/${encodePathSegment(appName)}`, { method: 'PUT', body: JSON.stringify(config) })
  }

  function listRumSourceMaps(appName: string): Promise<{ sourcemaps: RumSourceMap[] }> {
    return request(`/rum/sourcemaps?${new URLSearchParams({ app_name: appName })}`)
  }

  async function deleteRumSourceMap(appName: string, map: Pick<RumSourceMap, 'app_version' | 'file_url_suffix'>): Promise<void> {
    const params = new URLSearchParams({ app_name: appName, app_version: map.app_version, file_url_suffix: map.file_url_suffix })
    await request(`/rum/sourcemaps?${params}`, { method: 'DELETE' })
  }

  function rumCohorts(appName: string, firstAction: string, signal?: AbortSignal): Promise<RumCohortReport> {
    const params = new URLSearchParams({ app_name: appName })
    if (firstAction) params.set('first_action', firstAction)
    return request(`/rum/cohorts?${params}`, { signal })
  }

  async function rumSession(id: string): Promise<{ events: RumRecord[] }> {
    return await request(`/rum/session/${encodePathSegment(id)}`)
  }

  // ── ArgoCD API ──

  async function getArgoApps(): Promise<ArgoApp[]> {
    const res = await request<{ applications: ArgoApp[] }>('/argocd/applications')
    return res.applications || []
  }

  async function getArgoApp(name: string): Promise<ArgoAppDetail> {
    return await request<ArgoAppDetail>(`/argocd/applications/${encodePathSegment(name)}`)
  }

  async function getArgoAppSets(): Promise<ArgoAppSet[]> {
    const res = await request<{ applicationsets: ArgoAppSet[] }>('/argocd/applicationsets')
    return res.applicationsets || []
  }

  // ── FluxCD (v2) API ──

  async function getFluxResources(): Promise<FluxResource[]> {
    const res = await request<{ resources: FluxResource[] }>('/fluxcd/resources')
    return res.resources || []
  }

  async function getFluxSources(): Promise<FluxSource[]> {
    const res = await request<{ sources: FluxSource[] }>('/fluxcd/sources')
    return res.sources || []
  }

  async function getFluxResource(kind: string, name: string): Promise<FluxResourceDetail> {
    return await request<FluxResourceDetail>(
      `/fluxcd/resources/${encodePathSegment(kind)}/${encodePathSegment(name)}`,
    )
  }

  // ── Kubernetes (read-only) API ──

  async function getK8sSummary(): Promise<K8sSummary> {
    return await request<K8sSummary>('/kubernetes/summary')
  }

  async function getK8sNamespaces(): Promise<K8sResource[]> {
    const res = await request<{ namespaces: K8sResource[] }>('/kubernetes/namespaces')
    return res.namespaces || []
  }

  async function getK8sResources(kind: string, namespace?: string): Promise<K8sResource[]> {
    const qs = namespace ? `?namespace=${encodeURIComponent(namespace)}` : ''
    const res = await request<{ resources: K8sResource[] }>(`/kubernetes/resources/${encodePathSegment(kind)}${qs}`)
    return res.resources || []
  }

  async function getK8sResource(kind: string, namespace: string, name: string): Promise<K8sResourceDetail> {
    const ns = namespace || '_'
    return await request<K8sResourceDetail>(
      `/kubernetes/resources/${encodePathSegment(kind)}/${encodePathSegment(ns)}/${encodePathSegment(name)}`,
    )
  }

  // ── Custom Skills API ──

  async function listCustomSkills(): Promise<CustomSkill[]> {
    const res = await request<{ skills: CustomSkill[] }>('/custom-skills')
    return res.skills || []
  }

  async function getCustomSkill(id: string): Promise<CustomSkill> {
    return await request<CustomSkill>(`/custom-skills/${encodePathSegment(id)}`)
  }

  async function createCustomSkill(req: CreateCustomSkillRequest): Promise<CustomSkill> {
    return await request<CustomSkill>('/custom-skills', {
      method: 'POST',
      body: JSON.stringify(req),
    })
  }

  async function updateCustomSkill(id: string, req: UpdateCustomSkillRequest): Promise<CustomSkill> {
    return await request<CustomSkill>(`/custom-skills/${encodePathSegment(id)}`, {
      method: 'PUT',
      body: JSON.stringify(req),
    })
  }

  async function deleteCustomSkill(id: string): Promise<void> {
    await request(`/custom-skills/${encodePathSegment(id)}`, { method: 'DELETE' })
  }

  // ── Group API ──

  async function listGroups(): Promise<{ groups: Group[] }> {
    return await request('/groups')
  }

  async function createGroup(data: {
    name: string
    description?: string
    scopes?: string[]
    permissions?: string[]
  }): Promise<Group> {
    return await request('/groups', {
      method: 'POST',
      body: JSON.stringify(data),
    })
  }

  async function updateGroup(id: string, data: {
    description?: string
    scopes?: string[]
    permissions?: string[]
  }): Promise<Group> {
    return await request(`/groups/${encodePathSegment(id)}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    })
  }

  async function deleteGroup(id: string): Promise<void> {
    await request(`/groups/${encodePathSegment(id)}`, { method: 'DELETE' })
  }

  async function setGroupTenants(id: string, tenantIds: string[]): Promise<Group> {
    return await request(`/groups/${encodePathSegment(id)}/tenants`, {
      method: 'PUT',
      body: JSON.stringify({ tenant_ids: tenantIds }),
    })
  }

  async function getUserGroups(userId: string): Promise<{ group_ids: string[] }> {
    return await request(`/users/${encodePathSegment(userId)}/groups`)
  }

  async function setUserGroups(userId: string, groupIds: string[]): Promise<{ group_ids: string[] }> {
    return await request(`/users/${encodePathSegment(userId)}/groups`, {
      method: 'PUT',
      body: JSON.stringify({ group_ids: groupIds }),
    })
  }

  // ── Tenant API ──

  async function listTenants({ includeDetails = false } = {}): Promise<{ tenants: Tenant[] }> {
    return await request(includeDetails ? '/tenants?include_details=true' : '/tenants')
  }

  async function createTenant(name: string, opts?: {
    auth_required?: boolean
    ingest_auth_required?: boolean
    signals?: Partial<SignalFlags>
  }): Promise<Tenant> {
    const body: Record<string, unknown> = { name }
    if (opts?.auth_required != null) body.auth_required = opts.auth_required
    if (opts?.ingest_auth_required != null) body.ingest_auth_required = opts.ingest_auth_required
    if (opts?.signals) body.signals = opts.signals
    return await request('/tenants', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  }

  async function deleteTenant(id: string): Promise<void> {
    await request(`/tenants/${encodePathSegment(id)}`, { method: 'DELETE' })
  }

  async function toggleTenant(id: string, enabled: boolean): Promise<Tenant> {
    return await request<Tenant>(`/tenants/${encodePathSegment(id)}/toggle`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    })
  }

  async function setTenantAuthRequired(id: string, auth_required: boolean): Promise<Tenant> {
    return await request<Tenant>(`/tenants/${encodePathSegment(id)}/auth`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ auth_required }),
    })
  }

  async function setTenantIngestAuthRequired(id: string, ingest_auth_required: boolean): Promise<Tenant> {
    return await request<Tenant>(`/tenants/${encodePathSegment(id)}/ingest-auth`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ingest_auth_required }),
    })
  }

  async function getTenantRetention(tenantId: string): Promise<TenantRetention> {
    return await request<TenantRetention>(`/tenants/${encodePathSegment(tenantId)}/retention`)
  }

  async function setTenantRetention(tenantId: string, retention: TenantRetention): Promise<TenantRetention> {
    return await request<TenantRetention>(`/tenants/${encodePathSegment(tenantId)}/retention`, {
      method: 'PUT',
      body: JSON.stringify(retention),
    })
  }

  function getTenantRetentionMetadata(id: string, signal: keyof TenantRetentionRules['limits'], lookup?: { key: string } | { field: string; prefix?: string }) {
    const params = new URLSearchParams({ signal, ...lookup })
    return request<string[]>(`/tenants/${encodePathSegment(id)}/retention-metadata?${params}`)
  }

  function getTenantRetentionRules(id: string) {
    return request<TenantRetentionRules>(`/tenants/${encodePathSegment(id)}/retention-rules`)
  }

  function setTenantRetentionRules(id: string, policy: Pick<TenantRetentionRules, 'rules' | 'keep_only'>) {
    return request<TenantRetentionRules>(`/tenants/${encodePathSegment(id)}/retention-rules`, {
      method: 'PUT',
      body: JSON.stringify(policy),
    })
  }

  async function deleteTenantRetention(tenantId: string, signal: string): Promise<void> {
    await request(`/tenants/${encodePathSegment(tenantId)}/retention/${encodePathSegment(signal)}`, { method: 'DELETE' })
  }

  async function getTenantSignals(tenantId: string): Promise<TenantSignals> {
    return await request<TenantSignals>(`/tenants/${encodePathSegment(tenantId)}/signals`)
  }

  async function setTenantSignals(tenantId: string, signals: Partial<SignalFlags>): Promise<TenantSignals> {
    return await request<TenantSignals>(`/tenants/${encodePathSegment(tenantId)}/signals`, {
      method: 'PUT',
      body: JSON.stringify(signals),
    })
  }

  async function getGlobalRetention(): Promise<GlobalRetention> {
    return await request<GlobalRetention>('/retention/global')
  }

  async function setGlobalRetention(payload: { default_days: number; logs_days: number; metrics_days: number; apm_days: number; rum_replay_retention_days?: number }): Promise<GlobalRetention> {
    return await request<GlobalRetention>('/retention/global', {
      method: 'PUT',
      body: JSON.stringify(payload),
    })
  }

  // ── User API ──

  async function listUsers({ includeGroups = false } = {}): Promise<{ users: User[] }> {
    return await request(includeGroups ? '/users?include_groups=true' : '/users')
  }

  async function createUser(data: {
    username: string
    password?: string
    display_name?: string
    auth_provider?: 'local' | 'oidc' | 'saml'
    sso_provider_id?: string
    group_ids?: string[]
  }): Promise<User> {
    return await request('/users', {
      method: 'POST',
      body: JSON.stringify(data),
    })
  }

  async function deleteUser(id: string): Promise<void> {
    await request(`/users/${encodePathSegment(id)}`, { method: 'DELETE' })
  }

  // query-api requires current_password for self-service changes and for non-admin callers.
  async function changeUserPassword(id: string, password: string, currentPassword?: string): Promise<void> {
    await request(`/users/${encodePathSegment(id)}/password`, {
      method: 'PUT',
      body: JSON.stringify(currentPassword ? { password, current_password: currentPassword } : { password }),
    })
  }

  async function parseQuery(query: string, mode: 'logs' | 'spans'): Promise<{
    filters: Array<{ field: string; op: string; value: string | number }>
    search: string
    confidence: number
  }> {
    return await request('/parse-query', {
      method: 'POST',
      body: JSON.stringify({ query, mode }),
      invalidatesAnalytics: false,
    })
  }

  async function parsePromql(query: string, metricNames: string[] = []): Promise<{ promql: string; confidence: number }> {
    return await request('/parse-promql', {
      method: 'POST',
      body: JSON.stringify({ query, metric_names: promqlMetricHints(metricNames) }),
      invalidatesAnalytics: false,
    })
  }

  async function toggleUser(id: string, enabled: boolean): Promise<User> {
    return await request<User>(`/users/${encodePathSegment(id)}/toggle`, {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    })
  }

  // ── Auth API ──

  async function login(username: string, password: string): Promise<AuthResponse> {
    const response = await request<AuthResponse>('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    })
    // Keep the frontend contract cookie-only even if an older API build sends
    // a legacy token property. Session bearers must never leave HttpOnly cookies.
    return { user: response.user, session: response.session }
  }

  async function logout(): Promise<void> {
    await request('/auth/logout', { method: 'POST' })
  }

  async function getMe(activity = false): Promise<AuthResponse | GuestSession> {
    return activity
      // The heartbeat only renews the session cookie. It must not abort the
      // searches started by the same user interaction that triggered it.
      ? await request<AuthResponse>('/auth/activity', { method: 'POST', invalidatesAnalytics: false })
      : await request<AuthResponse | GuestSession>('/auth/me')
  }

  async function getPasswordPolicy(): Promise<PasswordPolicySettings> {
    const settings = await request<PasswordPolicySettings>('/settings/password-policy')
    if (!Number.isInteger(settings?.policy?.min_length) || !Number.isInteger(settings.max_bytes)) {
      throw new Error('Password policy is unavailable.')
    }
    return settings
  }

  async function savePasswordPolicy(policy: PasswordPolicy): Promise<PasswordPolicySettings> {
    return await request('/settings/password-policy', {
      method: 'PUT', body: JSON.stringify(policy),
    })
  }

  async function getSessionTimeoutSettings(): Promise<SessionTimeoutSettings> {
    return await request('/settings/session-policy')
  }

  async function saveSessionTimeoutSettings(idleTimeoutSeconds: number): Promise<SessionTimeoutSettings> {
    return await request('/settings/session-policy', {
      method: 'PUT', body: JSON.stringify({ idle_timeout_seconds: idleTimeoutSeconds }),
    })
  }

  async function listAuthSessions(admin = false): Promise<{ sessions: AuthSession[] }> {
    return await request(admin ? '/auth/admin/sessions' : '/auth/sessions')
  }

  async function revokeAuthSession(sessionId: string, admin = false): Promise<void> {
    const prefix = admin ? '/auth/admin/sessions' : '/auth/sessions'
    await request(`${prefix}/${encodePathSegment(sessionId)}`, { method: 'DELETE' })
  }

  // ── SSO API ──

  async function getSsoStatus(): Promise<SsoStatus> {
    return await request<SsoStatus>('/sso/status')
  }

  async function listSsoProviders(): Promise<{ providers: SsoProvider[] }> {
    return await request('/sso/providers')
  }

  async function saveSsoProvider(data: Partial<SsoProvider> & { client_secret?: string }): Promise<{ id: string; ok: boolean }> {
    return await request('/sso/providers', {
      method: 'POST',
      body: JSON.stringify(data),
    })
  }

  async function deleteSsoProvider(id: string): Promise<void> {
    await request(`/sso/providers/${encodePathSegment(id)}`, { method: 'DELETE' })
  }

  async function listIdpGroupMappings(): Promise<{ mappings: IdpGroupMapping[] }> {
    return await request('/sso/mappings')
  }

  async function createIdpGroupMapping(data: {
    idp_group: string
    rush_group_id: string
    provider_id?: string
  }): Promise<{ id: string; ok: boolean }> {
    return await request('/sso/mappings', {
      method: 'POST',
      body: JSON.stringify(data),
    })
  }

  async function updateIdpGroupMapping(id: string, data: {
    idp_group: string
    rush_group_id: string
  }): Promise<{ ok: boolean }> {
    return await request(`/sso/mappings/${encodePathSegment(id)}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    })
  }

  async function deleteIdpGroupMapping(id: string): Promise<void> {
    await request(`/sso/mappings/${encodePathSegment(id)}`, { method: 'DELETE' })
  }

  async function createSetupToken(provider?: string): Promise<SetupToken> {
    return await request<SetupToken>('/sso/setup-token', {
      method: 'POST',
      body: JSON.stringify({ purpose: 'sso_setup', provider: provider || '' }),
    })
  }

  async function exchangeSetupToken(token: string): Promise<SetupTokenValidation> {
    return await request<SetupTokenValidation>('/sso/setup-token/exchange', {
      method: 'POST',
      body: JSON.stringify({ token }),
    })
  }

  async function validateSetupSession(): Promise<SetupTokenValidation> {
    return await request<SetupTokenValidation>('/sso/setup-session')
  }

  async function completeSetupSession(): Promise<void> {
    await request('/sso/setup-session/complete', {
      method: 'POST',
    })
  }

  // ── Prometheus API ──

  async function promRequest<T>(path: string, context: string, workload?: Workload, signal?: AbortSignal): Promise<T> {
    const generation = getSessionGeneration()
    const tenant = useTenant().activeTenant.value
    const route = `/prom/api/v1${path}`
    const workloadHeader = workloadHeaders(workload)
    // Panels may intentionally share an expression. Share the read, with each
    // caller owning its subscription, instead of aborting another panel.
    const body = await analyticsRequestCoordinator.run({
      userId: storageUserId.value || 'anonymous', tenant, method: 'GET', route,
      variant: workloadHeader?.['X-Rush-Workload-Source'] || workloadHeader?.['X-Rush-Workload'] || 'interactive',
    }, async requestSignal => {
      const response = await authenticatedFetch(route, {
        headers: { 'X-Rush-Tenant': tenant, ...workloadHeader },
        signal: requestSignal,
      })
      if (!response.ok) throw await responseError(response, context)
      const text = await response.text()
      assertCurrentSession(generation)
      return text
    }, { signal })
    assertCurrentSession(generation)
    return parseResponseBody<{ data: T }>(body).data
  }

  async function promQuery(query: string, time?: number, signal?: AbortSignal): Promise<PromVectorResponse> {
    const at = time ?? Date.now() / 1000
    const req = metricsQuery(query, at, at)
    const result = await request<unknown>(QUERY_ENDPOINT, { method: 'POST', body: JSON.stringify(req), signal })
    return decodeQuery<{ data: PromVectorResponse }>(result, req).data
  }

  async function metricPreviews(
    names: string[], timeRange: { from: string; to: string }, signal?: AbortSignal,
  ): Promise<{ previews: Record<string, PromMatrixResult['values']> }> {
    return request('/query/metric-previews', {
      method: 'POST', body: JSON.stringify({ names, time_range: timeRange }), signal,
      invalidatesAnalytics: false,
    })
  }

  async function promQueryRange(
    query: string, start: number, end: number, step: number, workload?: Workload, signal?: AbortSignal
  ): Promise<PromMatrixResponse> {
    const req = metricsQuery(query, start, end, step)
    const result = await request<unknown>(QUERY_ENDPOINT, {
      method: 'POST', body: JSON.stringify(req), signal,
      headers: workloadHeaders(workload),
    })
    return decodeQuery<{ data: PromMatrixResponse }>(result, req).data
  }

  async function promLabels(match?: string): Promise<string[]> {
    const qs = match ? `?match[]=${encodeURIComponent(match)}` : ''
    return promRequest(`/labels${qs}`, 'Prometheus label query')
  }

  async function promLabelValues(label: string, match?: string): Promise<string[]> {
    const qs = match ? `?match[]=${encodeURIComponent(match)}` : ''
    return promRequest(`/label/${encodePathSegment(label)}/values${qs}`, 'Prometheus label-values query')
  }

  // ── Investigation Session API ──

  async function listInvestigationSessions(limit?: number): Promise<{ sessions: InvestigationSession[] }> {
    const qs = new URLSearchParams()
    if (limit) qs.set('limit', String(limit))
    const query = qs.toString()
    return await request(`/sessions${query ? '?' + query : ''}`)
  }

  async function getInvestigationSession(id: string): Promise<{ session: InvestigationSession; turns: InvestigationTurn[] }> {
    return await request(`/sessions/${encodePathSegment(id)}`)
  }

  async function deleteInvestigationSession(id: string): Promise<void> {
    await request(`/sessions/${encodePathSegment(id)}`, { method: 'DELETE' })
  }

  async function listInvestigationTemplates(): Promise<{ templates: InvestigationTemplate[] }> {
    return await request('/investigation-templates')
  }

  // ── BubbleUp API ──

  async function bubbleUp(data: BubbleUpRequest): Promise<BubbleUpResponse> {
    return await request('/bubbleup', {
      method: 'POST',
      body: JSON.stringify(data),
    })
  }

  // ── Monitor API ──

  async function listMonitors(signal?: AbortSignal): Promise<{ monitors: Monitor[] }> {
    return await request('/monitors', { signal })
  }

  async function getMonitor(id: string): Promise<{ monitor: Monitor; events: MonitorEvent[] }> {
    return await request(`/monitors/${encodePathSegment(id)}`)
  }

  async function createMonitor(data: Record<string, unknown>): Promise<Monitor> {
    return await request('/monitors', {
      method: 'POST',
      body: JSON.stringify(data),
    })
  }

  async function updateMonitor(id: string, data: Record<string, unknown>): Promise<Monitor> {
    return await request(`/monitors/${encodePathSegment(id)}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    })
  }

  async function deleteMonitor(id: string): Promise<void> {
    await request(`/monitors/${encodePathSegment(id)}`, { method: 'DELETE' })
  }

  async function listMonitorEvents(id: string): Promise<{ events: MonitorEvent[] }> {
    return await request(`/monitors/${encodePathSegment(id)}/events`)
  }

  async function previewSavedMonitor(id: string, lookbackSecs: number): Promise<MonitorPreview> {
    return request(`/monitors/${encodePathSegment(id)}/preview?lookback_secs=${lookbackSecs}`)
  }

  async function previewMonitor(config: Record<string, unknown>, signal?: AbortSignal): Promise<MonitorPreview> {
    const {
      type,
      eval_window_secs,
      lookback_secs,
      group_by,
      critical,
      critical_recovery,
      warning,
      warning_recovery,
      comparator,
      ...queryFields
    } = config
    return await request('/monitors/preview', {
      method: 'POST', signal,
      body: JSON.stringify({
        type,
        query_config: queryFields,
        eval_window_secs: eval_window_secs || 300,
        lookback_secs: lookback_secs || 10800,
        group_by: group_by || [],
        critical,
        critical_recovery,
        warning,
        warning_recovery,
        comparator: comparator || 'above',
      }),
    })
  }

  async function forecastSeries(metric: string, filter: string, signal: AbortSignal): Promise<{ resources: ForecastResource[]; truncated: boolean }> {
    const params = new URLSearchParams({ metric, filter })
    return await request(`/monitors/forecast/series?${params}`, { signal })
  }

  async function muteMonitor(id: string): Promise<void> {
    await request(`/monitors/${encodePathSegment(id)}/mute`, { method: 'POST' })
  }

  async function unmuteMonitor(id: string): Promise<void> {
    await request(`/monitors/${encodePathSegment(id)}/unmute`, { method: 'POST' })
  }

  async function monitorAutocomplete(params: {
    type: string
    prefix?: string
    metric?: string
    service?: string
  }): Promise<{ suggestions: string[] }> {
    const q = new URLSearchParams({ type: params.type })
    if (params.prefix) q.set('prefix', params.prefix)
    if (params.metric) q.set('metric', params.metric)
    if (params.service) q.set('service', params.service)
    return await request(`/monitors/autocomplete?${q.toString()}`)
  }

  async function monitorSuggest(data: Record<string, unknown>): Promise<{ suggestions: { text: string; severity: string }[] }> {
    return await request('/monitors/suggest', {
      method: 'POST',
      body: JSON.stringify(data),
    })
  }

  // ── Feature flags / app settings ──

  async function getRuntimeConfig(): Promise<{
    tenant: string
    runtime: Array<{ key: string; value: string | null; configured: boolean; sensitive: boolean; source: 'environment' | 'default' }>
  }> {
    return await request('/settings/config')
  }

  async function setDeployMarkersEnabled(enabled: boolean): Promise<{ enabled: boolean }> {
    return await request('/settings/deploy-markers', {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    })
  }

  async function setRumEnabled(enabled: boolean): Promise<{ enabled: boolean }> {
    return await request('/settings/rum', {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    })
  }

  async function getCloudwatchSetting(): Promise<{ enabled: boolean; default_tenant: string }> {
    return await request('/settings/cloudwatch')
  }

  async function setCloudwatchSetting(enabled: boolean, defaultTenant?: string): Promise<{ enabled: boolean; default_tenant: string }> {
    return await request('/settings/cloudwatch', {
      method: 'PUT',
      body: JSON.stringify(defaultTenant === undefined ? { enabled } : { enabled, default_tenant: defaultTenant }),
    })
  }

  async function getGuestAccess(): Promise<GuestAccess> {
    return request('/settings/guest-access')
  }

  async function setGuestAccess(enabled: boolean, scope?: Pick<GuestAccess, 'tenant_mode' | 'allowed_tenants'>): Promise<GuestAccess> {
    return request('/settings/guest-access', { method: 'PUT', body: JSON.stringify({ enabled, ...scope }) })
  }

  async function setExploreDefault(value: ExploreDefault): Promise<{ explore_default: ExploreDefault }> {
    return await request('/settings/explore-default', {
      method: 'PUT',
      body: JSON.stringify({ value }),
    })
  }

  async function setExportMaxRows(value: number): Promise<{ export_max_rows: number }> {
    return await request('/settings/export-max-rows', {
      method: 'PUT',
      body: JSON.stringify({ value }),
    })
  }

  async function getQueryLimits(): Promise<QueryLimitsResponse> {
    return await request('/settings/query-limits')
  }

  async function setQueryLimits(limits: QueryLimitsConfig): Promise<QueryLimitsResponse> {
    return await request('/settings/query-limits', {
      method: 'PUT',
      body: JSON.stringify(limits),
    })
  }

  // ── SRE agent investigation budget (admin) ──

  async function getSreAgentSettings(): Promise<{ enabled: boolean; tenant_mode: 'all' | 'selected'; allowed_tenants: string[]; model: string; allowed_models: Array<{ id: string; reasoning: string[] }>; model_suggestions: string[]; reasoning_effort: string; reasoning_levels: string[]; model_is_reasoning: boolean; max_tool_steps: number; max_llm_calls: number; defaults: { max_tool_steps: number; max_llm_calls: number } }> {
    return await request('/settings/sre-agent')
  }

  async function setSreAgentSettings(maxToolSteps: number, maxLlmCalls: number, model?: string, reasoningEffort?: string, allowedModels?: Array<{ id: string; reasoning: string[] }>): Promise<{ max_tool_steps: number; max_llm_calls: number }> {
    const body: Record<string, unknown> = { max_tool_steps: maxToolSteps, max_llm_calls: maxLlmCalls }
    if (model !== undefined) body.model = model
    if (reasoningEffort !== undefined) body.reasoning_effort = reasoningEffort
    if (allowedModels !== undefined) body.allowed_models = allowedModels
    return await request('/settings/sre-agent', {
      method: 'PUT',
      body: JSON.stringify(body),
    })
  }

  // Pull the live model list from the configured LLM provider (falls back to suggestions).
  async function getSreAgentModels(): Promise<{ models: string[]; source: string }> {
    return await request('/settings/sre-agent/models')
  }

  // User-facing model/thinking menu: the admin-defined policy. Any authenticated
  // user can read it to populate the investigation pickers (not admin-only).
  async function getSreAgentOptions(): Promise<{ models: SreAgentModelOption[]; default_model: string }> {
    return await request('/sre-agent/options')
  }

  async function listLlmProviders(): Promise<{ providers: LlmProvider[] }> {
    return await request('/settings/llm/providers')
  }

  async function createLlmProvider(input: LlmProviderInput): Promise<LlmProvider> {
    return await request('/settings/llm/providers', {
      method: 'POST',
      body: JSON.stringify(input),
    })
  }

  async function updateLlmProvider(id: string, input: LlmProviderInput): Promise<LlmProvider> {
    return await request(`/settings/llm/providers/${encodePathSegment(id)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    })
  }

  async function deleteLlmProvider(id: string): Promise<void> {
    await request(`/settings/llm/providers/${encodePathSegment(id)}`, { method: 'DELETE' })
  }

  async function discoverLlmModels(id: string): Promise<{ models: string[] }> {
    return await request(`/settings/llm/providers/${encodePathSegment(id)}/models`)
  }

  async function listLlmModels(): Promise<{ models: LlmModel[] }> {
    return await request('/settings/llm/models')
  }

  async function createLlmModel(input: LlmModelInput): Promise<LlmModel> {
    return await request('/settings/llm/models', {
      method: 'POST',
      body: JSON.stringify(input),
    })
  }

  async function updateLlmModel(id: string, input: LlmModelInput): Promise<LlmModel> {
    return await request(`/settings/llm/models/${encodePathSegment(id)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    })
  }

  async function deleteLlmModel(id: string): Promise<void> {
    await request(`/settings/llm/models/${encodePathSegment(id)}`, { method: 'DELETE' })
  }

  async function setSreAgentEnabled(enabled: boolean): Promise<{ enabled: boolean }> {
    return await request('/settings/sre-agent', {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    })
  }

  async function setSreAgentTenantAccess(tenantMode: 'all' | 'selected', allowedTenants: string[]): Promise<{ ok: boolean; tenant_mode: 'all' | 'selected'; allowed_tenants: string[] }> {
    return await request('/settings/sre-agent', {
      method: 'PUT',
      body: JSON.stringify({ tenant_mode: tenantMode, allowed_tenants: allowedTenants }),
    })
  }

  async function previewTraceSampling(policy: TraceSamplingPolicy, signal: AbortSignal): Promise<TraceSamplingPreviewResult> {
    return await request('/traces/sampling-preview', {
      method: 'POST',
      body: JSON.stringify(policy),
      signal,
      invalidatesAnalytics: false,
    })
  }

  async function traceSamplingOptions(windowMinutes: TraceSamplingPolicy['window_minutes'], signal: AbortSignal): Promise<TraceSamplingOption[]> {
    return await request(`/traces/sampling-options?window_minutes=${windowMinutes}`, { signal })
  }

  async function getTraceSamplingDraft(signal: AbortSignal): Promise<TraceSamplingDraft> {
    return await request('/settings/trace-sampling', { signal })
  }

  async function saveTraceSamplingDraft(draft: TraceSamplingDraft, signal: AbortSignal): Promise<TraceSamplingDraft> {
    return await request('/settings/trace-sampling', {
      method: 'PUT', body: JSON.stringify(draft), signal, invalidatesAnalytics: false,
    })
  }

  // ── Metric Firewall API ──

  async function listMetricFirewall(): Promise<{ rules: MetricFirewallRule[] }> {
    return await request('/metric-firewall')
  }

  async function previewMetricFirewall(
    rule: MetricFirewallInput,
    ruleId: string | null,
    samples: MetricFirewallSample[],
    signal: AbortSignal,
  ): Promise<MetricFirewallPreviewResult> {
    return await request('/metric-firewall/preview', {
      method: 'POST',
      body: JSON.stringify({ rule, rule_id: ruleId, samples }),
      signal,
      invalidatesAnalytics: false,
    })
  }

  async function createMetricFirewall(input: MetricFirewallInput): Promise<MetricFirewallRule> {
    return await request('/metric-firewall', {
      method: 'POST',
      body: JSON.stringify(input),
    })
  }

  async function updateMetricFirewall(id: string, input: MetricFirewallInput): Promise<MetricFirewallRule> {
    return await request(`/metric-firewall/${encodePathSegment(id)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    })
  }

  async function deleteMetricFirewall(id: string): Promise<void> {
    await request(`/metric-firewall/${encodePathSegment(id)}`, { method: 'DELETE' })
  }

  // ── Explore export (CSV/JSON file download) ──

  async function exportExplore(opts: {
    signal: 'logs' | 'spans'
    time_range: { from: string; to: string }
    filters: Filter[]
    limit: number
    search?: string
    format: 'csv' | 'json'
    query_text?: string
  }, abortSignal?: AbortSignal): Promise<{ blob: Blob; filename: string }> {
    const { activeTenant } = useTenant()
    const path = opts.signal === 'logs' ? '/logs/export' : '/query/export'
    const res = await authenticatedFetch(`${API_BASE}${path}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Rush-Tenant': activeTenant.value },
      signal: abortSignal,
      body: JSON.stringify({
        time_range: opts.time_range,
        filters: opts.filters,
        limit: opts.limit,
        search: opts.search,
        format: opts.format,
        query_text: opts.query_text,
      }),
    })
    if (!res.ok) {
      try { await res.body?.cancel() } catch { /* best effort: release the body */ }
      throw new Error(safeApiErrorMessage(res.status, 'Export'))
    }
    let downloadResponse = res
    if (res.status === 202) {
      type ExportJob = {
        state: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'expired'
        status_url: string
        download_url?: string
        error?: string
      }
      const safeJobPath = (value: string): string => {
        if (!/^\/api\/v1\/exports\/[0-9a-f-]{36}(?:\/download)?$/.test(value)) {
          throw new Error('Export returned an invalid job location.')
        }
        return value
      }
      let job = await res.json() as ExportJob
      const deadline = Date.now() + 10 * 60 * 1000
      while (job.state === 'queued' || job.state === 'running') {
        if (Date.now() >= deadline) throw new Error('Export is still running. Try again shortly.')
        await new Promise(resolve => window.setTimeout(resolve, 1000))
        const statusResponse = await authenticatedFetch(safeJobPath(job.status_url), {
          credentials: 'same-origin',
          signal: abortSignal,
          headers: { 'X-Rush-Tenant': activeTenant.value },
        })
        if (!statusResponse.ok) {
          try { await statusResponse.body?.cancel() } catch { /* best effort */ }
          throw new Error(safeApiErrorMessage(statusResponse.status, 'Export status'))
        }
        job = await statusResponse.json() as ExportJob
      }
      if (job.state !== 'completed' || !job.download_url) {
        throw new Error(job.error || `Export ${job.state}.`)
      }
      downloadResponse = await authenticatedFetch(safeJobPath(job.download_url), {
        credentials: 'same-origin',
        signal: abortSignal,
        headers: { 'X-Rush-Tenant': activeTenant.value },
      })
      if (!downloadResponse.ok) {
        try { await downloadResponse.body?.cancel() } catch { /* best effort */ }
        throw new Error(safeApiErrorMessage(downloadResponse.status, 'Export download'))
      }
    }
    const blob = await downloadResponse.blob()
    const cd = downloadResponse.headers.get('Content-Disposition') || ''
    const m = cd.match(/filename="?([^"]+)"?/)
    const filename = m ? m[1]! : `rush-${opts.signal}.${opts.format}`
    return { blob, filename }
  }

  // ── Audit log API (admin-only, tamper-evident) ──

  async function getAuditEvents(params?: AuditQueryParams): Promise<AuditListResponse> {
    const qs = new URLSearchParams()
    if (params?.from) qs.set('from', params.from)
    if (params?.to) qs.set('to', params.to)
    if (params?.actor) qs.set('actor', params.actor)
    if (params?.action) qs.set('action', params.action)
    if (params?.resource_type) qs.set('resource_type', params.resource_type)
    if (params?.outcome) qs.set('outcome', params.outcome)
    if (params?.tenant_id) qs.set('tenant_id', params.tenant_id)
    if (params?.q) qs.set('q', params.q)
    if (params?.limit != null) qs.set('limit', String(params.limit))
    if (params?.offset != null) qs.set('offset', String(params.offset))
    const query = qs.toString()
    return await request(`/audit${query ? '?' + query : ''}`)
  }

  async function verifyAuditChain(): Promise<AuditVerifyResponse> {
    return await request('/audit/verify')
  }

  return {
    loading, error,
    getPasswordPolicy, savePasswordPolicy,
    login, logout, getMe, listAuthSessions, revokeAuthSession, getSessionTimeoutSettings, saveSessionTimeoutSettings,
    getAuditEvents, verifyAuditChain,
    getTrace, queryEvents, queryExplore, queryCount, queryTimeseries, openInvestigationStream, getServices, serviceGraph, serviceTagBreakdown, serviceSignals, serviceOverview, serviceEndpoints, serviceErrors, suggestValues, queryGroup,
    queryLogs, getLogDetail, getLogContext, countLogs, groupLogs, logPatterns, scatterPoints, getLogHistogram, getLogViews, saveLogViews, suggestLogValues,
    listSavedQueries, getSavedQuery, createSavedQuery, updateSavedQuery, deleteSavedQuery,
    listNotebooks, getNotebook, createNotebook, updateNotebook, deleteNotebook,
    createNotebookCell, updateNotebookCell, deleteNotebookCell, reorderNotebookCells,
    listDashboards, getDashboard, createDashboard, updateDashboard, deleteDashboard,
    exportDashboard, importDashboard, listDashboardTemplates, createFromTemplate,
    listDashboardVersions, getDashboardVersion, restoreDashboardVersion,
    createWidget, updateWidget, deleteWidget,
    listChannels, createChannel, updateChannel, deleteChannel, testChannel, notifyChannel, listNotificationLog,
    listAlertRoutes, createAlertRoute, updateAlertRoute, deleteAlertRoute,
    listMaintenanceWindows, createMaintenanceWindow, deleteMaintenanceWindow,
    listFunnels, createFunnel, updateFunnel, deleteFunnel, runFunnel, funnelTraces,
    listSlos, createSlo, getSlo, updateSlo, replaceSloMaintenanceExclusions, deleteSlo, listSloEvents,
    listAnomalyRules, createAnomalyRule, getAnomalyRule, updateAnomalyRule, deleteAnomalyRule, listAllAnomalyEvents, getAnomalyEvent, getEventCorrelations, getEventEvidence, analyzeAnomalyEvent,
    listDeploys, createDeploy, queryProfiles, profileSeries,
    listApiKeys, createApiKey, deleteApiKey,
    listServiceLinks, createServiceLink, deleteServiceLink,
    getStats,
    getSystemMetrics,
    getStoragePartitions,
    getIngestBuffer,
    getUsage, getLabelBreakdown, getTelemetryQuality, getNoiseWaste,
    getUsageMeteringSummary, getUsageMeteringBreakdown, getUsageMeteringTenantBreakdown, getUsageMeteringTenants,
    rumApps, queryRumEvents, rumVitals, rumAppVitals, rumPages, rumErrors, rumSessions, rumSession, rumCohorts,
    rumSummary, rumAppOverview, rumAnalyticsBatch, rumAnalyticsOverview, rumBreakdown, rumPageVitals, rumPageBackend, rumHeatmap, rumSessionTraces,
    rumTraceSession, rumErrorDetail, setRumErrorStatus, rumReplay, deleteRumReplay,
    getRumConfig, setRumConfig, listRumSourceMaps, deleteRumSourceMap,
    promQuery, promQueryRange, metricPreviews, promLabels, promLabelValues,
    getArgoApps, getArgoApp, getArgoAppSets,
    getFluxResources, getFluxSources, getFluxResource,
    getK8sSummary, getK8sNamespaces, getK8sResources, getK8sResource,
    listCustomSkills, getCustomSkill, createCustomSkill, updateCustomSkill, deleteCustomSkill,
    getSsoStatus, listSsoProviders, saveSsoProvider, deleteSsoProvider, listIdpGroupMappings, createIdpGroupMapping, updateIdpGroupMapping, deleteIdpGroupMapping, createSetupToken, exchangeSetupToken, validateSetupSession, completeSetupSession,
    listGroups, createGroup, updateGroup, deleteGroup, setGroupTenants, getUserGroups, setUserGroups,
    listTenants, createTenant, deleteTenant, toggleTenant, setTenantAuthRequired, setTenantIngestAuthRequired, getTenantRetention, setTenantRetention, deleteTenantRetention, getTenantRetentionMetadata, getTenantRetentionRules, setTenantRetentionRules, getTenantSignals, setTenantSignals, getGlobalRetention, setGlobalRetention,
    listUsers, createUser, deleteUser, changeUserPassword, toggleUser, parseQuery, parsePromql,
    listInvestigationSessions, getInvestigationSession, deleteInvestigationSession, listInvestigationTemplates,
    bubbleUp,
    listMonitors, getMonitor, createMonitor, updateMonitor, deleteMonitor, listMonitorEvents, previewMonitor, previewSavedMonitor, forecastSeries, muteMonitor, unmuteMonitor, monitorAutocomplete, monitorSuggest,
    getRuntimeConfig, getGuestAccess, setGuestAccess, setExploreDefault, setExportMaxRows, getQueryLimits, setQueryLimits, getSreAgentSettings, setSreAgentSettings, getSreAgentModels, getSreAgentOptions, setSreAgentEnabled, setSreAgentTenantAccess, listLlmProviders, createLlmProvider, updateLlmProvider, deleteLlmProvider, discoverLlmModels, listLlmModels, createLlmModel, updateLlmModel, deleteLlmModel, setDeployMarkersEnabled, setRumEnabled, getCloudwatchSetting, setCloudwatchSetting, exportExplore,
    listMetricFirewall, previewMetricFirewall, createMetricFirewall, updateMetricFirewall, deleteMetricFirewall,
    previewTraceSampling, traceSamplingOptions, getTraceSamplingDraft, saveTraceSamplingDraft,
  }
}
