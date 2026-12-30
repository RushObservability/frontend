// ── Auth types ──

export interface AuthUser {
  id: string
  username: string
  display_name: string
  tenant_id: string
  role: string
}

export interface AuthSession {
  session_id: string
  user_id: string
  username: string
  tenant_id: string
  auth_method: 'local' | 'oidc' | 'saml'
  provider_id: string
  created_at: string
  last_seen_at: string
  idle_expires_at: string
  absolute_expires_at: string
  current: boolean
}

export type QueryWorkloadClass = 'interactive' | 'dashboard' | 'background' | 'export' | 'integration'

export interface QueryWorkloadBudget {
  global_concurrency: number
  per_tenant_concurrency: number
  queue_timeout_ms: number
  request_timeout_secs: number
  max_time_range_secs: number
  max_execution_time_secs: number
  max_rows_to_read: number
  max_bytes_to_read: number
  max_result_rows: number
  max_memory_usage: number
  spill_threshold_bytes: number
  max_threads: number
}

export type QueryLimitsConfig = Record<QueryWorkloadClass, QueryWorkloadBudget>

export interface QueryLimitsResponse {
  limits: QueryLimitsConfig
  defaults?: QueryLimitsConfig
}

export interface RushEvent {
  timestamp: number
  trace_id: string
  span_id: string
  parent_span_id: string
  service_name: string
  service_version: string
  environment: string
  host_name: string
  http_method: string
  http_path: string
  http_status_code: number
  duration_ns: number
  status: string
  attributes: string
  event_timestamps: number[]
  event_names: string[]
  event_attributes: string[]
  link_trace_ids: string[]
  link_span_ids: string[]
  /** Explore Traces only rows: whether any span in this row's trace is an error. */
  trace_error?: boolean
}

export interface SpanNode {
  span_name?: string
  kind?: string
  span_id: string
  parent_span_id: string
  service_name: string
  service_version: string
  http_method: string
  http_path: string
  http_status_code: number
  duration_ns: number
  status: string
  timestamp: string
  attributes: Record<string, unknown>
  events: SpanEvent[]
  children: SpanNode[]
}

export interface SpanEvent {
  timestamp: string
  name: string
  attributes: Record<string, unknown>
}

export interface TraceResponse {
  truncated?: boolean
  trace_id: string
  spans: SpanNode[]
  span_count: number
  duration_ns: number
  services: string[]
}

export interface Filter {
  field: string
  op: string
  value: string | number | boolean
}

export interface QueryRequest {
  time_range: { from: string; to: string }
  filters: Filter[]
  group_by?: string[]
  aggregation?: string
  limit?: number
  offset?: number
  search?: string
  /**
   * Authenticated keyset cursor from a prior response. The backend binds it to
   * the active tenant, filters, search text, time range, and projection.
   */
  cursor?: string
  /**
   * Optional column projection. `'list'` returns only the ~10 columns the Explore
   * table renders (slim rows, lower bandwidth). Omitting it returns the full wide row
   * (with attributes/events/links) exactly as before — required by the Explore list's
   * span-event derivation and detail panel, so the UI leaves this unset.
   */
  columns?: 'list'
}

export interface CountBucket {
  bucket: string
  count: number
  error_count: number
}

/** Fixed horizontal chart bounds in Unix seconds. */
export interface TimeDomain {
  from: number
  to: number
}

export type ExploreCountKind = 'exact' | 'capped' | 'estimated'

export interface ExploreSummaryValue {
  key: string
  count: number
}

export interface ExploreSearchRequest {
  display_fields?: string[]
  signal: 'spans' | 'logs'
  time_range: { from: string; to: string }
  filters: Filter[]
  search?: string
  limit?: number
  interval?: string
  group_by?: string
  /** Return result rows and pagination metadata. Defaults to true. */
  include_rows?: boolean
  /** Return the exact total, histogram, facets, and groups. Defaults to true. */
  include_summary?: boolean
}

export interface ExploreSearchResponse<T extends RushEvent | LogRecord = RushEvent | LogRecord> {
  signal: 'spans' | 'logs'
  rows: T[]
  next_cursor?: string
  count: {
    value: number
    kind: ExploreCountKind
  }
  summary: {
    histogram: CountBucket[]
    facets: {
      services: ExploreSummaryValue[]
      statuses: ExploreSummaryValue[]
      methods: ExploreSummaryValue[]
    }
    groups: ExploreSummaryValue[]
    interval_secs: number
  }
  errors: {
    histogram?: string
    facets?: string
    groups?: string
  }
  query_stats: {
    clickhouse_queries: number
    matched_rows: number
    matched_logical_bytes: number
    time_to_first_results_ms: number
    response_bytes: number
  }
}

export interface ServiceEntry {
  service_name: string
  http_path: string
  http_method: string
  last_seen: string
  request_count: number
}

export interface GroupResult {
  key: string
  count: number
}

export interface GroupResponse {
  field: string
  groups: GroupResult[]
  total: number
}

export interface QueryFilter {
  id: string
  field: string
  op: string
  value: string
}

export type SavedQueryVisibility = 'private' | 'group' | 'tenant'

export interface SavedQuery {
  id: string
  name: string
  filters: QueryFilter[]
  groupBy: string
  timePreset: number
  createdAt: number
  search?: string
  viewMode?: 'spans' | 'logs'
  description?: string
  /** Unset for queries kept only in this browser (signed-out use). */
  visibility?: SavedQueryVisibility
  /** Set when `visibility` is `group`. */
  groupId?: string
  ownerId?: string
  ownerName?: string
}

/** Saved query as stored by the API (`/api/v1/saved-queries`). */
export interface ApiSavedQuery {
  id: string
  tenant_id: string
  name: string
  description: string
  visibility: SavedQueryVisibility
  group_id: string
  owner_id: string
  owner_name: string
  query: {
    filters: { field: string; op: string; value: string }[]
    search: string
    group_by: string
    time_preset: number
    view_mode: '' | 'spans' | 'logs'
  }
  created_at: string
  updated_at: string
}

export type SavedQueryInput = Pick<ApiSavedQuery, 'name' | 'description' | 'visibility' | 'group_id' | 'query'>

/** A group the signed-in user belongs to, offered as a sharing target. */
export interface SavedQueryGroup {
  id: string
  name: string
}

// ── Log types ──

export interface LogRecord {
  DisplayValues?: Record<string, string>
  Timestamp: number
  TraceId: string
  SpanId: string
  SeverityText: string
  SeverityNumber: number
  ServiceName: string
  Body: string
  ResourceAttributes: Record<string, string>
  ScopeName: string
  LogAttributes: Record<string, string>
  TimestampNs?: string
  BlockNumber?: string
  BlockOffset?: string
  BodyHash?: string
  CursorHash?: string
}

// ── Stats types ──

export interface SignalStats {
  total_events: number
  events_per_sec: number
  events_today: number
}

export interface MetricStats {
  total_datapoints: number
  datapoints_per_sec: number
  datapoints_today: number
  unique_series: number
}

export interface TableStorage {
  table_name: string
  total_rows: number
  bytes_on_disk: number
  compressed_bytes: number
  uncompressed_bytes: number
  bytes_local: number
  bytes_object_store: number
}

export interface StatsResponse {
  spans: SignalStats
  logs: SignalStats
  metrics: MetricStats
  storage: TableStorage[]
  object_store_enabled: boolean
  usage?: StatsUsage
}

// ── Per-partition tiered storage (Settings → Storage tiers) ──
export interface PartitionStorage {
  table: string
  signal: string            // logs | traces | metrics | other
  partition: string
  rows: number
  bytes_total: number
  bytes_local: number
  bytes_object_store: number
  tier: 'local' | 'cold' | 'mixed'
  move_after_days: number
  retention_days: number
  delete_at?: number        // epoch seconds (ground truth)
  move_at_estimate?: number // epoch seconds (estimate)
}

export interface PartitionStorageResponse {
  object_store_enabled: boolean
  now: number               // server epoch seconds
  partitions: PartitionStorage[]
}

// ── Prometheus types ──

export interface PromMetric { [key: string]: string }
export interface PromVectorResult { metric: PromMetric; value: [number, string] }
export interface PromMatrixResult { metric: PromMetric; values: [number, string][] }
export interface PromVectorResponse { resultType: 'vector'; result: PromVectorResult[] }
export interface PromMatrixResponse { resultType: 'matrix'; result: PromMatrixResult[] }

// ── Dashboard types ──

export type WidgetType = 'timeseries' | 'heatmap' | 'histogram' | 'pie' | 'bar' | 'table' | 'counter' | 'log-patterns' | 'state-timeline' | 'scatter'

export interface WidgetPosition {
  col: number
  row: number
  col_span: number
  row_span: number
}

/** One independently executable query inside a dashboard panel. */
export interface WidgetPanelQuery {
  /** Stable Grafana-style reference used in the editor and future expressions (A, B, C...). */
  ref_id: string
  source: 'spans' | 'metrics' | 'logs'
  /** Human-friendly legend label. Empty falls back to the query/series name. */
  alias?: string
  /** Optional series color; charts fall back to the shared palette. */
  color?: string
  /** Y-axis used by this query's series in time-series panels. */
  axis?: 'left' | 'right'
  /** Hidden queries remain configured but are not executed or rendered. */
  hidden?: boolean
  filters: Filter[]
  group_by?: string[]
  aggregation?: string
  interval?: string
  limit?: number
  promql?: string
  x_field?: string
  y_field?: string
}

export interface WidgetQueryConfig {
  x_field?: string
  y_field?: string
  time_range_minutes: number
  /** Multi-query panels. When absent, legacy top-level fields below remain supported. */
  queries?: WidgetPanelQuery[]
  filters: Filter[]
  group_by?: string[]
  aggregation?: string
  interval?: string
  limit?: number
  promql?: string
  /** Query backend: 'spans' (default) = span query API; 'metrics' = PromQL; 'logs' = logs API. */
  source?: 'spans' | 'metrics' | 'logs'
}

// ── Dashboard template variables (Grafana-style) ──
export type DashboardVariableType = 'query' | 'static' | 'textbox'

export interface DashboardVariable {
  /** Token name used in queries as $name / ${name}. */
  name: string
  /** Optional human label for the dropdown; defaults to name. */
  label?: string
  type: DashboardVariableType
  /** For type 'query': the span field whose distinct values populate the dropdown (e.g. service_name). */
  field?: string
  /** For type 'static': the selectable values. */
  options?: string[]
  /** Initial selected value. */
  default?: string
  /** Add an "All" option (drops the filter / expands to .* in PromQL). */
  include_all?: boolean
}

/** Sentinel stored in the selected-values map when a variable's "All" option is chosen. */
export const VAR_ALL = '$__all'

export interface Widget {
  id: string
  dashboard_id: string
  title: string
  widget_type: WidgetType
  query_config: WidgetQueryConfig
  position: WidgetPosition
  display_config: Record<string, unknown>
  created_at: string
  updated_at: string
}

export interface DashboardDefaults {
  time_range_minutes: number
  refresh_interval_secs: number
}

export interface Dashboard {
  defaults?: DashboardDefaults
  id: string
  name: string
  description: string
  tenant_id: string
  owner_id: string
  visibility: 'private' | 'tenant' | 'global'
  tags: string[]
  variables: DashboardVariable[]
  created_at: string
  updated_at: string
}

export interface DashboardWithWidgets extends Dashboard {
  widgets: Widget[]
}

export interface DashboardTemplate {
  id: string
  name: string
  description: string
  category: string
  is_builtin: boolean
  template_json: Record<string, unknown>
  tags: string[]
  created_at: string
}

export interface DashboardExport {
  format_version: string
  exported_at: string
  dashboard: {
    defaults?: DashboardDefaults
    name: string
    description: string
    visibility: string
    tags: string[]
  }
  widgets: Array<{
    title: string
    widget_type: string
    query_config: Record<string, unknown>
    position: Record<string, unknown>
    display_config: Record<string, unknown>
  }>
}

export interface DashboardVersionSummary {
  id: string
  dashboard_id: string
  /** Audit action of the edit that produced this version, e.g. `dashboard_widget.update`. */
  reason: string
  created_by: string
  created_by_name: string
  created_at: string
}

export interface DashboardVersion extends DashboardVersionSummary {
  snapshot: {
    dashboard: DashboardExport['dashboard'] & { variables?: DashboardVariable[] }
    widgets: Array<DashboardExport['widgets'][number] & { id: string }>
  }
}

export interface WidgetData {
  patterns?: LogPattern[]
  pattern_total?: number
  scatter_points?: ScatterPoint[]
  truncated?: boolean
  source?: 'logs' | 'spans'
  x_field?: string
  y_field?: string
  step_secs?: number
  diagnostic_requests?: import('../lib/queryDiagnostics').DiagnosticRequest[]
  type: WidgetType
  buckets?: CountBucket[]
  groups?: Array<{ key: string; count: number }>
  rows?: Record<string, unknown>[]
  count?: number
  /** Multi-series timeseries (PromQL/metrics source): each series is a label + [unixSec, value] points. */
  series?: Array<{ name: string; points: [number, number][]; color?: string; ref_id?: string; axis?: 'left' | 'right' }>
  /** Requested query window. Charts keep this domain even when samples cover only part of it. */
  time_domain?: TimeDomain
  /** Individual query failures when at least one sibling query still returned data. */
  query_errors?: Array<{ ref_id: string; message: string }>
}

export interface LogPattern {
  service: string
  severity: string
  template: string
  example: string
  trace_id: string
  last_seen: string
  count: number
  buckets: [number, number][]
  total_count: number
}

export interface ScatterPoint {
  x: number
  y: number
  timestamp: string
  trace_id: string
  span_id: string
  service: string
  label: string
  error: number
}

export interface TimelineState {
  value: number
  label: string
  color: 'green' | 'yellow' | 'red' | 'blue' | 'purple'
}

// ── Alert types ──

export type ChannelType = 'slack' | 'slack_app' | 'email' | 'webhook' | 'pagerduty' | 'rootly' | 'discord' | 'alertmanager'

export interface NotificationChannel {
  id: string
  tenant_id: string
  name: string
  channel_type: ChannelType
  config: Record<string, any>
  enabled: boolean
  created_at: string
}

export interface NotificationLogEntry {
  id: string
  channel_id: string
  tenant_id: string
  alert_type: string
  alert_name: string
  severity: string
  status: string
  error: string
  created_at: string
}

export interface AlertRoute {
  id: string
  tenant_id: string
  name: string
  enabled: boolean
  priorities: number[]
  tag_matchers: Record<string, string>
  channel_ids: string[]
  created_at: string
  updated_at: string
}

export interface AlertRouteInput {
  name: string
  enabled: boolean
  priorities: number[]
  tag_matchers: Record<string, string>
  channel_ids: string[]
}

// Legacy alert-rules types removed — Monitors (see Monitor) is the single
// alerting system. Notification-channel types remain (shared infrastructure).

// ── SLO types ──

export type SloWindowType = 'rolling_1h' | 'rolling_24h' | 'rolling_7d' | 'rolling_30d'
export type SloState = 'compliant' | 'breaching' | 'no_data'
export type SloType = 'trace' | 'metric'
export type SloIndicatorType = 'availability' | 'latency' | 'threshold'
export type SloThresholdOp = 'lt' | 'lte' | 'gt' | 'gte'
export type SloMaintenanceRepeat = 'once' | 'daily' | 'weekly'

export interface SloMaintenancePeriod {
  starts_at: string
  ends_at: string
}

export interface SloMaintenanceWindow extends SloMaintenancePeriod {
  name: string
  repeat: SloMaintenanceRepeat
}

export interface SloMaintenanceEvaluation {
  revision: number
  excluded_seconds: number
  excluded_total: number
  excluded_bad: number
  periods: SloMaintenancePeriod[]
}

export interface Slo {
  id: string
  name: string
  description: string
  enabled: boolean
  slo_type: SloType
  indicator_type: SloIndicatorType
  service_name: string
  metric_name: string
  error_promql: string
  total_promql: string
  window_type: SloWindowType
  target_percentage: number
  threshold_ms: number | null
  threshold_value: number | null
  threshold_op: SloThresholdOp | null
  error_filters: Filter[]
  total_filters: Filter[]
  eval_interval_secs: number
  notification_channel_ids: string[]
  state: SloState
  error_budget_remaining: number | null
  error_count: number | null
  total_count: number | null
  last_eval_at: string | null
  last_breached_at: string | null
  maintenance_supported?: boolean
  maintenance_revision?: number
  maintenance_windows?: SloMaintenanceWindow[]
  maintenance_evaluation?: SloMaintenanceEvaluation | null
  created_at: string
  updated_at: string
}

export interface SloEvent {
  id: string
  slo_id: string
  state: string
  error_count: number
  total_count: number
  error_budget_remaining: number
  message: string
  created_at: string
}

// ── Service Graph types ──

export interface GraphNode {
  service_name: string
  request_count: number
  error_count: number
  avg_duration_ms: number
  p50_ms: number
  p95_ms: number
  p99_ms: number
}

export interface GraphEdge {
  source: string
  target: string
  request_count: number
  error_count: number
  avg_duration_ms: number
}

export interface ServiceGraph {
  nodes: GraphNode[]
  edges: GraphEdge[]
}

export interface DatabaseTimeBreakdown {
  system: string
  target: string
  calls: number
  total_ms: number
  p95_ms: number
}

export interface ServiceTimeBreakdown {
  service_name: string
  minutes: number
  request_count: number
  wall_time_ms: number
  application_time_ms: number
  database_time_ms: number
  database_call_time_ms: number
  database_calls: number
  databases: DatabaseTimeBreakdown[]
}

export type ServiceTagDimension = 'region' | 'version' | 'endpoint'

export interface ServiceTagBucket {
  timestamp_ms: number
  requests: number
  errors: number
  p95_ms: number
}

export interface ServiceTagGroup {
  value: string | null
  requests: number
  errors: number
  p95_ms: number
  other_values: number
  untagged_requests: number
  buckets: ServiceTagBucket[]
}

export interface ServiceTagBreakdown {
  bucket_seconds: number
  total_requests: number
  groups: ServiceTagGroup[]
}

export interface ServiceTimeBreakdownBucket {
  bucket: string
  request_count: number
  wall_time_ms: number
  application_time_ms: number
  database_time_ms: number
  database_calls: number
}

export interface ServiceTimeBreakdownTimeseries {
  service_name: string
  minutes: number
  interval: string
  buckets: ServiceTimeBreakdownBucket[]
}

// Latency distribution for a single service. `exp` is a log2(ms) bucket
// exponent: the bucket covers [2^exp, 2^(exp+1)) ms.
export interface LatencyHistBucket {
  exp: number
  count: number
}

export interface LatencyHistogram {
  buckets: LatencyHistBucket[]
  p50_ms: number
  p95_ms: number
  p99_ms: number
  total: number
}

// Per-endpoint (or per-operation) RED metrics for a service.
export interface EndpointRow {
  endpoint: string   // "GET /articles/:id" (server) or "db.select" (operation)
  method: string     // "GET" | "" (operations have no method)
  path: string       // "/articles/:id" | ""
  req: number
  errors: number
  p50_ms: number
  p95_ms: number
  p99_ms: number
}

export interface EndpointsResponse {
  endpoints: EndpointRow[]
  mode: string       // "server" | "operation"
}

// One grouped error: an errored endpoint (status×method×path) or a normalized
// log-message template, depending on mode.
export interface ErrorGroup {
  key: string          // "503 POST /articles" or the message template
  status_code: number  // endpoint mode; 0 for message mode
  method: string
  path: string
  severity: string     // message mode ("ERROR"|"WARN"|"FATAL")
  example: string      // message mode: a representative raw line
  count: number
  last_seen: string
}

export interface ServiceErrorsResponse {
  groups: ErrorGroup[]
  mode: string         // "endpoint" | "message"
}

export interface ServiceSignals {
  monitors: { total: number; alerting: number; warning: number }
  slos: { total: number; breaching: number }
  anomaly_rules: { total: number; firing: number }
}

export interface ServiceOverview {
  latency_histogram: LatencyHistogram | null
  time_breakdown: ServiceTimeBreakdown | null
  time_breakdown_timeseries: ServiceTimeBreakdownTimeseries | null
  endpoints: EndpointsResponse | null
  endpoint_errors: ServiceErrorsResponse | null
  meta: { partial: boolean }
}

// Edition access status returned by the API.
export interface LicenseStatus {
  valid: boolean
  status: 'active' | 'expired' | 'invalid' | 'unlicensed'
  customer: string | null
  plan: string
  entitlements: string[]
  expires_at: string | null
  reason: string | null
}

// ── APM / Timeseries types ──

export interface TimeseriesBucket {
  bucket: string
  count: number
  error_count: number
  avg_duration_ms: number
  p50_ms: number
  p95_ms: number
  p99_ms: number
}

export interface GroupedTimeseriesBucket extends TimeseriesBucket {
  group_key: string
}

export interface LatencyHeatmapCell {
  bucket: string
  /** Quarter-decade bin in milliseconds. The lower bound is 10^(latency_bin / 4). */
  latency_bin: number
  count: number
  error_count: number
}

export interface TimeseriesResponse {
  buckets: TimeseriesBucket[] | GroupedTimeseriesBucket[]
  heatmap?: LatencyHeatmapCell[]
  grouped: boolean
  /** Groups past the server's top 24 were dropped. Absent from older APIs. */
  truncated?: boolean
}

// ── Deploy types ──

export interface DeployMarker {
  id: string
  service_name: string
  version: string
  commit_sha: string
  description: string
  environment: string
  deployed_by: string
  deployed_at: string
}

// ── API Key types ──

export interface ApiKey {
  id: string
  name: string
  prefix: string
  tenant_id: string
  key_type: 'query' | 'ingest' | 'rum' | 'legacy'
  /** Query keys: `viewer` or `write`. Empty for ingest keys and on older APIs. */
  role?: ApiKeyRole | ''
  /** RUM keys: browser origins allowed to send with this key. Empty allows any origin. */
  allowed_origins?: string[]
  /** Query keys: may use the SRE agent and natural-language search. Absent on older APIs. */
  agent?: boolean
  signals: string[]
  rate_limit_per_minute: number
  source_cidrs: string[]
  created_at: string
}

export type ApiKeyRole = 'viewer' | 'write'

export interface ApiKeyCreated extends ApiKey {
  key: string
}

// ── Service Link types ──

export interface ServiceLink {
  tenant_id: string
  service_name: string
  github_repo: string
  github_installation_id: number
  github_repository_id: number
  default_branch: string
  root_path: string
  updated_at: string
}

// ── Usage tracking types ──

export interface UsageEntry {
  signal_name: string
  signal_type: string
  source: string
  last_queried_at: string
  query_count: number
  low_duration_ms?: number | null
  avg_duration_ms?: number | null
  high_duration_ms?: number | null
  low_result_rows?: number | null
  avg_result_rows?: number | null
  high_result_rows?: number | null
  query_samples?: number
}

export interface UnusedMetric {
  metric_name: string
}

export interface CardinalityEntry {
  metric_name: string
  series_count: number
  label_count: number
}

export interface LabelCardinality {
  label_key: string
  unique_values: number
}

export interface LabelBreakdownResponse {
  metric_name: string
  labels: LabelCardinality[]
  total_series: number
}

export interface UsageResponse {
  usage: UsageEntry[]
  total: number
  unused: UnusedMetric[]
  cardinality: CardinalityEntry[]
}

// ── Usage metering types (per-tenant ingest volume) ──

export interface UsageMeteringSignalCounts {
  events_count: number
  bytes_count: number
}

export interface UsageMeteringSummary {
  tenant_id: string
  from: string
  to: string
  signals: Record<string, UsageMeteringSignalCounts>
  totals: UsageMeteringSignalCounts
}

export interface UsageMeteringBreakdownBucket {
  timestamp: string
  signals: Record<string, UsageMeteringSignalCounts>
}

export interface UsageMeteringBreakdown {
  tenant_id: string
  interval: string
  buckets: UsageMeteringBreakdownBucket[]
}

export interface UsageMeteringTenantBreakdownBucket {
  timestamp: string
  tenants: Record<string, UsageMeteringSignalCounts>
}

export interface UsageMeteringTenantBreakdown {
  interval: string
  buckets: UsageMeteringTenantBreakdownBucket[]
}

export interface UsageMeteringTenantEntry {
  tenant_id: string
  events_count: number
  bytes_count: number
  signals: Record<string, UsageMeteringSignalCounts>
}

export interface UsageMeteringTenantsResponse {
  tenants: UsageMeteringTenantEntry[]
}

export interface StatsUsageSignal {
  events_count: number
  bytes_count: number
}

export interface StatsUsage {
  traces: StatsUsageSignal
  logs: StatsUsageSignal
  metrics: StatsUsageSignal
  rum: StatsUsageSignal
}

// ── Anomaly types ──

export type AnomalyState = 'normal' | 'anomalous' | 'no_data'

export interface AnomalyRule {
  id: string
  name: string
  description: string
  enabled: boolean
  source: 'prometheus' | 'apm'
  pattern: string
  query: string
  service_name: string
  apm_metric: string
  sensitivity: number
  alpha: number
  eval_interval_secs: number
  window_secs: number
  split_labels: string[]
  notification_channel_ids: string[]
  state: AnomalyState
  last_eval_at: string | null
  last_triggered_at: string | null
  created_at: string
  updated_at: string
}

export interface AnomalyEvent {
  id: string
  rule_id: string
  state: string
  metric: string
  value: number
  expected: number
  deviation: number
  message: string
  created_at: string
}

export interface AnomalyEventWithRule extends AnomalyEvent {
  rule_name: string
}

// ── AI Analysis types ──

export interface AIAnalysisResponse {
  analysis: string
  model: string
}

// ── Investigation Session types ──

export interface InvestigationSession {
  id: string
  tenant_id: string
  title: string
  status: string
  template_id: string
  created_by: string
  created_at: string
  updated_at: string
}

export interface InvestigationTurn {
  id: string
  session_id: string
  turn_index: number
  role: string
  content: string
  tool_calls: string
  report_kind: string
  created_at: string
}

export interface InvestigationTemplate {
  id: string
  name: string
  description: string
  prompt_modifier: string
  auto_tools: string[]
}

// ── Tenant types ──

export interface SignalFlags {
  profiles?: boolean
  logs: boolean
  apm: boolean
  metrics: boolean
  rum: boolean
}

export interface SignalDropped {
  profiles?: number
  logs: number
  apm: number
  metrics: number
  rum: number
}

export interface TenantSignals {
  signals: SignalFlags
  dropped: SignalDropped
}

export interface Tenant {
  id: string
  name: string
  enabled: boolean
  auth_required: boolean
  ingest_auth_required: boolean
  created_at: string
  signals?: SignalFlags
  retention?: TenantRetention
  dropped?: SignalDropped
}

export interface TenantRetention {
  last_run?: {
    finished_at: number
    success: boolean
    dry_run: boolean
    events_deleted: number | null
  }
  rule_count?: number
  metrics_days?: number | null
  traces_days?: number | null
  logs_days?: number | null
}

export interface RetentionTerm {
  field: 'service_name' | 'url' | 'metadata' | 'metric_name' | 'explore'
  key?: string
  op: 'eq' | 'neq' | 'contains' | 'regex' | 'gt' | 'gte' | 'lt' | 'lte'
  value: string
}

export interface RetentionMatch extends RetentionTerm {
  and?: RetentionTerm[]
}

export interface TenantRetentionRule extends RetentionMatch {
  signal: 'logs' | 'traces' | 'metrics'
  retain_days: number
}

export interface TenantRetentionRules {
  rules: TenantRetentionRule[]
  keep_only: {
    signal: TenantRetentionRule['signal']
    matches: RetentionMatch[]
    delete_others_after_days: number
  }[]
  limits: Record<TenantRetentionRule['signal'], number>
  enabled: boolean
  dry_run: boolean
}

export interface GlobalRetention {
  default_days: number
  logs_days: number
  metrics_days: number
  apm_days: number
  effective_logs: number
  effective_metrics: number
  effective_apm: number
  /** Session replay TTL, separate from the APM cap. Absent on older APIs. */
  rum_replay_retention_days?: number
}

// ── Group types ──

export interface Group {
  id: string
  name: string
  description: string
  scopes: string[]
  permissions: string[]
  system: boolean
  tenant_ids: string[]
  created_at: string
}

// ── User types ──

export interface User {
  id: string
  username: string
  display_name: string
  tenant_id: string
  enabled: boolean
  created_at: string
  group_ids?: string[]
}

// ── Custom Skills types ──

export interface CustomSkill {
  id: string
  name: string
  title: string
  description: string
  content: string
  allowed_tools: string[]
  enabled: boolean
  created_by: string
  created_at: string
  updated_at: string
}

export interface CreateCustomSkillRequest {
  name: string
  title: string
  description: string
  content: string
  allowed_tools?: string[]
  enabled?: boolean
}

export interface UpdateCustomSkillRequest {
  title: string
  description: string
  content: string
  allowed_tools?: string[]
  enabled?: boolean
}

// ── Correlation types ──

export interface CorrelatedService {
  name: string
  total: number
  buckets: { timestamp: string; count: number }[]
}

export interface CorrelationLog {
  timestamp: string
  service_name: string
  severity_text: string
  body: string
  trace_id: string
}

export interface CorrelationResponse {
  status_code: number
  window_from: string
  window_to: string
  services: CorrelatedService[]
  logs: CorrelationLog[]
}

export interface AnomalyEventEvidence {
  logs: Pick<LogRecord, 'Timestamp' | 'ServiceName' | 'SeverityText' | 'Body' | 'TraceId'>[] | null
  spans: Pick<RushEvent, 'timestamp' | 'service_name' | 'trace_id' | 'status' | 'duration_ns'
    | 'http_method' | 'http_path' | 'http_status_code' | 'event_names' | 'event_timestamps' | 'event_attributes'>[] | null
  meta: { partial: boolean }
}

// ── RUM types ──

export interface RumRecord {
  Timestamp: number
  AppName: string
  AppVersion: string
  Environment: string
  SessionId: string
  UserId: string
  PageUrl: string
  PagePath: string
  ViewName: string
  Referrer: string
  BrowserName: string
  BrowserVersion: string
  OsName: string
  OsVersion: string
  DeviceType: string
  ScreenWidth: number
  ScreenHeight: number
  EventType: string
  EventName: string
  VitalName: string
  VitalValue: number
  VitalRating: string
  ErrorMessage: string
  ErrorStack: string
  ErrorType: string
  InteractionTarget: string
  InteractionType: string
  DurationMs: number
  TraceId: string
  SpanId: string
  Attributes: string
}

export interface RumVitalsSummary {
  VitalName: string
  p75: number
  good_pct: number
  needs_improvement_pct: number
  poor_pct: number
}

export interface RumAppVitalRow extends RumVitalsSummary {
  AppName: string
}

export interface RumPageStats {
  PagePath: string
  views: number
  unique_sessions: number
  avg_load_ms: number
  error_count: number
}

export interface RumCohort {
  week_start: string
  new_users: number
  returned: Array<number | null>
}

export interface RumCohortReport {
  as_of: string
  cohort_start: string
  cohort_end: string
  coverage_start: string
  coverage: {
    total_sessions: number
    missing_user_id_sessions: number
  }
  first_actions: string[]
  cohorts: RumCohort[]
}

export interface RumSessionSummary {
  SessionId: string
  UserId: string
  browser: string
  page_count: number
  error_count: number
  duration_s: number
  first_seen: string
  // Rollup fields from the extended sessions endpoint.
  session_id: string
  user_id: string
  anonymous_id: string
  start: string
  end: string
  duration_ms: number
  entry_page: string
  exit_page: string
  page_views: number
  frustration_count: number
  console_error_count: number
  click_count: number
  os: string
  device: string
  country: string
  environment: string
  has_replay: boolean
  activity_score: number
}

export type RumSessionSort = 'recent' | 'errors' | 'frustration' | 'duration' | 'activity'

export interface RumSessionsRequest {
  app_name?: string
  time_range: { from: string; to: string }
  filters: Filter[]
  sort?: RumSessionSort
  has_replay?: boolean
  has_error?: boolean
  has_frustration?: boolean
  limit?: number
  offset?: number
}

export interface RumAppEntry {
  AppName: string
  cnt: number
}

export interface RumSummary {
  sessions: number
  users: number
  visitors: number
  page_views: number
  errors: number
  error_sessions: number
  /** error_sessions / sessions, 0..1 */
  error_rate: number
  avg_load_ms: number
  /** 0..1 */
  bounce_rate: number
}

export interface RumSessionTrace {
  trace_id: string
  timestamp: string
  name: string
  status: string
  http_status: number
  duration_ms: number
  service: string
}

export interface RumTraceSession {
  session_id: string
  app_name: string
  timestamp: string
  has_replay: boolean
}

export type RumIssueStatus = 'active' | 'resolved' | 'ignored'

export interface RumIssue {
  fingerprint: string
  error_type: string
  message: string
  count: number
  sessions: number
  users: number
  first_seen: string
  last_seen: string
  app_versions: string[]
  sample_stack: string
  status: RumIssueStatus
  /** `ts` is the bucket start in epoch seconds. */
  buckets: Array<{ ts: number; count: number }>
}

export interface RumIssueOccurrence {
  session_id: string
  timestamp: string
  page_path: string
  user_id: string
  trace_id: string
  has_replay: boolean
}

export interface RumStackFrame {
  function: string
  file: string
  line: number
  column: number
  source_line?: string
}

export interface RumIssueDetail extends RumIssue {
  occurrences: RumIssueOccurrence[]
  symbolicated_stack?: RumStackFrame[] | null
}

export interface RumSourceMap {
  app_version: string
  file_url_suffix: string
  uploaded_at: string
  bytes: number
}

export interface RumAnalyticsTotals {
  visitors: number
  sessions: number
  page_views: number
  bounce_rate: number
  avg_session_duration_ms: number
}

export type RumBreakdownDimension = 'path' | 'entry_page' | 'exit_page' | 'referrer' | 'referrer_domain'
  | 'utm_source' | 'utm_medium' | 'utm_campaign' | 'browser' | 'os' | 'device' | 'country' | 'language'

export interface RumBreakdownRow {
  value: string
  visitors: number
  sessions: number
  page_views: number
  bounce_rate: number
}

/** A `/rum/vitals` row grouped by page. The value column follows the requested percentile. */
export interface RumPageVitalRow {
  PagePath?: string
  page_path?: string
  VitalName: string
  value?: number
  p75?: number
  good_pct?: number
  needs_improvement_pct?: number
  poor_pct?: number
}

export interface RumAppOverview {
  summary: RumSummary | null
  vitals: RumVitalsSummary[] | null
  pages: RumPageStats[] | null
  errors: Pick<RumIssue, 'fingerprint' | 'message' | 'error_type' | 'count' | 'sessions'>[] | null
  sessions: Pick<RumSessionSummary, 'SessionId' | 'UserId' | 'browser' | 'page_count' | 'error_count' | 'duration_s'>[] | null
  meta: { partial: boolean }
}

export interface RumAnalyticsBatch {
  overview: { current: RumAnalyticsTotals; previous: RumAnalyticsTotals } | null
  breakdowns: Partial<Record<RumBreakdownDimension, RumBreakdownRow[]>> | null
  vitals: RumPageVitalRow[] | null
  percentile: 75 | 90 | 99
  meta: { partial: boolean }
}

export interface RumPageBackendEndpoint {
  service: string
  name: string
  count: number
  p75_ms: number
  error_rate: number
}

export interface RumHeatmapPoint {
  x_pct: number
  y_px: number
  count: number
  fixed: boolean
}

export interface RumHeatmap {
  clicks: RumHeatmapPoint[]
  scroll: Array<{ depth_pct: number; sessions: number }>
  rage_clicks: RumHeatmapPoint[]
}

export type RumReplayMode = 'always' | 'on-error'
export type RumReplayPrivacy = 'mask' | 'mask-user-input' | 'allow'

/** Remote SDK config for one app. Null fields fall back to the SDK's local config. */
export interface RumRemoteConfig {
  enabled: boolean | null
  sample_rate: number | null
  replay_enabled: boolean | null
  replay_sample_rate: number | null
  replay_mode: RumReplayMode | null
  replay_privacy: RumReplayPrivacy | null
}

// ── ArgoCD types ──

export interface ArgoApp {
  name: string
  project: string
  health_status: string
  health_message: string
  sync_status: string
  sync_revision: string
  repo: string
  path: string
  dest_namespace: string
  dest_server: string
  last_synced_at: string
  conditions_count: number
  images: string[]
}

export interface ArgoCondition {
  type: string
  message: string
  lastTransitionTime?: string
  last_transition_time?: string
}

export interface ArgoResource {
  group?: string
  kind: string
  name: string
  namespace?: string
  health?: { status?: string; message?: string }
  status?: string
  health_status?: string
  health_message?: string
  sync_status?: string
}

export interface ArgoHistoryEntry {
  revision: string
  deployed_at: string
  source_repo: string
  source_path?: string
}

export interface ArgoSource {
  repo: string
  path: string
  chart: string
  target_revision: string
  ref?: string
}

export interface ArgoAppDetail {
  sources?: ArgoSource[]
  name: string
  project: string
  health_status: string
  health_message: string
  sync_status: string
  sync_revision: string
  repo: string
  path: string
  chart: string
  target_revision: string
  dest_namespace: string
  dest_server: string
  last_synced_at: string
  conditions: ArgoCondition[]
  unhealthy_resources: ArgoResource[]
  history: ArgoHistoryEntry[]
  images: string[]
  operation_phase: string
  operation_message: string
}

export interface ArgoAppSet {
  name: string
  generators: string[]
  health_status: string
  conditions_count: number
  app_count: number
}

// ── FluxCD (v2) types ──
export interface FluxResource {
  kind: string // "Kustomization" | "HelmRelease"
  name: string
  namespace: string
  ready: string // "True" | "False" | "Unknown"
  message: string
  suspended: boolean
  reconciling: boolean
  source: string // sourceRef "Kind/name"
  revision: string
  last_reconciled_at: string
}

export interface FluxSource {
  kind: string // "GitRepository" | "OCIRepository" | "HelmRepository" | "Bucket"
  name: string
  namespace: string
  ready: string
  message: string
  suspended: boolean
  url: string
  revision: string
  last_reconciled_at: string
}

export interface FluxCondition {
  type: string
  status: string
  reason: string
  message: string
  last_transition_time: string
}

export interface FluxResourceDetail {
  kind: string
  name: string
  namespace: string
  ready: string
  ready_reason: string
  message: string
  suspended: boolean
  reconciling: boolean
  source: string
  path: string
  last_applied_revision: string
  last_attempted_revision: string
  last_reconciled_at: string
  interval: string
  chart: string
  chart_version: string
  depends_on: string[]
  conditions: FluxCondition[]
}

// ── Kubernetes (read-only) types ──
export interface K8sSummary {
  nodes_ready: number
  nodes_total: number
  pods_running: number
  pods_total: number
  pods_unhealthy: number
  namespaces: number
  warnings: number
}

export interface K8sResource {
  kind: string
  name: string
  namespace: string
  creation_ts: string
  unhealthy: boolean
  cols: Record<string, string>
}

export interface K8sCondition {
  type: string
  status: string
  reason: string
  message: string
  last_transition_time: string
}

export interface K8sContainer {
  name: string
  image: string
  ready: boolean
  restarts: number
  state: string
  reason: string
}

export interface K8sEvent {
  type: string
  reason: string
  message: string
  count: number
  last_timestamp: string
}

export interface K8sResourceDetail {
  summary: K8sResource
  conditions: K8sCondition[]
  containers: K8sContainer[]
  owners: Array<{ kind: string; name: string }>
  events: K8sEvent[]
  labels: Record<string, string>
}

// ── SSO types ──

export interface SsoProvider {
  id: string
  name: string
  protocol: string
  enabled: boolean
  client_id: string
  issuer_url: string
  oidc_scopes: string
  groups_claim: string
  email_claim: string
  first_name_claim: string
  last_name_claim: string
  jit_provisioning: boolean
  default_group_id: string
  admission_policy: 'global_viewer' | 'group' | 'deny'
  // SAML-specific fields
  saml_idp_metadata_url: string
  saml_idp_sso_url: string
  saml_idp_cert: string
  saml_sp_entity_id: string
}

export interface IdpGroupMapping {
  id: string
  idp_group: string
  rush_group_id: string
  provider_id: string
}

export interface SsoStatus {
  enabled: boolean
  provider_name: string
  protocol: string
  local_auth_restricted: boolean
}

export interface SetupToken {
  token: string
  url: string
}

export interface SetupTokenValidation {
  valid: boolean
  provider: string
}

// ── BubbleUp types ──

export interface BubbleUpValue {
  value: string
  selection_count: number
  baseline_count: number
  selection_pct: number
  baseline_pct: number
  lift: number
}

export interface BubbleUpDimension {
  name: string
  values: BubbleUpValue[]
}

export interface BubbleUpResponse {
  dimensions: BubbleUpDimension[]
  selection_count: number
  baseline_count: number
}

export interface BubbleUpRequest {
  selection: { from: string; to: string }
  baseline: { from: string; to: string }
  signal: string
  filters: Filter[]
  /** Free-text explore search applied to both the selection and baseline. */
  search?: string
  top_k?: number
  selection_min_duration_ns?: number
  selection_max_duration_ns?: number
  selection_errors_only?: boolean
  exclude_selection_from_baseline?: boolean
}

// ── Monitor types ──

export type MonitorComparator = 'above' | 'above_or_equal' | 'equal' | 'below_or_equal' | 'below'

export interface Monitor {
  id: string
  tenant_id: string
  name: string
  type: 'metric' | 'log' | 'apm' | 'composite' | 'forecast'
  query_config: any
  critical: number | null
  critical_recovery: number | null
  warning: number | null
  warning_recovery: number | null
  comparator: MonitorComparator
  eval_window_secs: number
  eval_interval_secs: number
  group_by: string[]
  state: 'ok' | 'warn' | 'alert' | 'no_data'
  group_states: Record<string, string>
  no_data_action: string
  no_data_timeframe: number
  message: string
  notification_channels: string[]
  renotify_interval: number | null
  tags: string[]
  priority: number | null
  enabled: boolean
  last_eval_at: string | null
  last_triggered_at: string | null
  created_by: string
  created_at: string
  updated_at: string
  rule_version?: number
}

export interface MonitorEvent {
  id: string
  monitor_id: string
  tenant_id?: string
  group_key: string
  prev_state: string
  new_state: string
  value: number | null
  threshold: number | null
  message: string
  created_at: string
  evidence?: MonitorEvidence | null
}

export interface ForecastResource {
  service: string
  attributes: Record<string, string>
  resource_attributes: Record<string, string>
}

export interface CapacityForecastConfig {
  metric_name: string
  resource: ForecastResource
  input_unit: 'ratio' | 'percent'
  horizon_secs: number
}

export interface CapacityForecast {
  evaluated_at: string
  history_from: string
  horizon_end: string
  threshold_pct: number
  current_pct: number | null
  projected_pct: number | null
  crossing_at: string | null
  no_data: 'insufficient_history' | 'stale' | 'invalid_unit' | null
  history: { timestamp: string; value: number }[]
  projection: { timestamp: string; value: number }[]
}

export type MonitorEvidenceQuery =
  | { kind: 'apm'; service: string; metric: string; endpoint_filter?: string | null }
  | { kind: 'log'; search: string; service: string; severities: string[]; filters: Array<{ field: string; op: string; value: string }> }
  | { kind: 'promql'; expression: string; series: Record<string, string> | null }
  | { kind: 'metric'; metric_name: string; aggregation: string; filters: Array<{ key: string; value: string }> }
  | ({ kind: 'forecast'; crossing_at: string | null } & CapacityForecastConfig)
  | { kind: 'composite'; formula: string; members: Record<string, boolean> }

export interface MonitorEvidence {
  rule_version: number
  rule_name: string
  comparator: MonitorComparator
  window_start: string | null
  evaluated_at: string
  group_by: string[]
  query: MonitorEvidenceQuery
}

export interface MonitorPreview {
  forecast?: CapacityForecast
  current_value: number | null
  timeseries: { timestamp: string; value: number }[]
  series?: Array<{
    group_key: string
    points: { timestamp: string; value: number }[]
  }>
  simulated_events?: Array<{
    timestamp: string
    group_key: string
    previous_state: string
    state: string
    value: number
    threshold: number | null
  }>
  bucket_secs?: number
}

export interface RumIngestPayload {
  meta: {
    app_name: string
    app_version?: string
    environment?: string
    session_id?: string
    user_id?: string
    page_url?: string
    page_path?: string
    view_name?: string
    referrer?: string
    browser_name?: string
    browser_version?: string
    os_name?: string
    os_version?: string
    device_type?: string
    screen_width?: number
    screen_height?: number
  }
  events: Array<{
    event_type: string
    event_name?: string
    timestamp?: number
    vital_name?: string
    vital_value?: number
    vital_rating?: string
    error_message?: string
    error_stack?: string
    error_type?: string
    interaction_target?: string
    interaction_type?: string
    duration_ms?: number
    trace_id?: string
    span_id?: string
    attributes?: string
  }>
}

// ── Maintenance Windows ──

export interface MaintenanceWindow {
  id: string
  name: string
  /** `all`, `monitor:<id>`, or `tag:<key>:<value>`. */
  scope: string
  /** RFC 3339 UTC. */
  starts_at: string
  ends_at: string
  created_at: string
  created_by: string
  status: 'scheduled' | 'active' | 'ended'
}

export interface CreateMaintenanceWindowRequest {
  name: string
  scope?: string
  starts_at: string
  ends_at: string
}

// ── Trace Funnels ──

export interface FunnelStep {
  label: string
  service_name?: string
  http_path_prefix?: string
  min_status_code?: number
  max_status_code?: number
}

export interface Funnel {
  id: string
  name: string
  steps: FunnelStep[]
  created_at: string
}

export interface FunnelResultStep {
  label: string
  count: number
  pct_of_first: number
  pct_of_prev: number
  drop_off: number
}

export interface FunnelTraceQuery {
  from: string
  to: string
  scope: string
}

export type FunnelEntrySpan = Pick<RushEvent,
  'timestamp' | 'trace_id' | 'span_id' | 'service_name' | 'http_method' | 'http_path' | 'http_status_code' | 'duration_ns' | 'status'
> & { span_name: string }

export interface FunnelResult {
  funnel_id: string
  ordered?: boolean
  step_query?: FunnelTraceQuery
  drop_off_query?: FunnelTraceQuery
  steps: FunnelResultStep[]
}

export interface TraceSamplingRule {
  service?: string
  scope: 'any_span' | 'server_span' | 'root_span'
  http_status?: string
  method?: string
  route?: string
  minimum_root_duration_ms?: number
  require_rare_route?: boolean
  keep_percent: number
}

export interface TraceSamplingOption {
  service: string
  method: string
  route: string
  http_status: number
  root: number
  server: number
}

export interface TraceSamplingPolicy {
  window_minutes: 15 | 60
  rules?: TraceSamplingRule[]
}

export interface TraceSamplingDraft extends TraceSamplingPolicy {
  rules: TraceSamplingRule[]
}

export interface TraceSamplingRetention {
  total: number
  kept: number
}

export interface TraceSamplingPreviewResult {
  from: string
  to: string
  window_minutes: number
  settling_seconds: number
  coverage: {
    scanned_spans: number
    observed_minutes: number
    sampled_traces: number
    sample_limit: number
    discovery_capped: boolean
    trace_sample_capped: boolean
    incomplete_traces: number
    boundary_traces: number
    span_capped_traces: number
    traces_without_route: number
  }
  retention: TraceSamplingRetention
  rule_retention: TraceSamplingRetention[]
  fallback_retention: TraceSamplingRetention
  cohorts: {
    errors: TraceSamplingRetention
    slow: TraceSamplingRetention
    rare_routes: TraceSamplingRetention
  }
  rare_route_threshold: number
  rare_route_count: number
  rare_routes_zero_kept: number
  rare_routes: Array<{
    service: string
    method: string
    route: string
    retention: TraceSamplingRetention
  }>
}

// ── Metric Firewall ──

export interface MetricFirewallRule {
  id: string
  name: string
  enabled: number            // 0 | 1 from GET
  action: 'allow' | 'block' | 'drop_label'
  metric_pattern: string
  metric_regex: number       // 0 | 1
  match_label_key: string
  match_label_value: string
  match_label_value_regex: number  // 0 | 1
  drop_label_pattern: string
  drop_label_regex: number   // 0 | 1
  created_at: string
}

export interface MetricFirewallInput {
  name: string
  enabled: boolean
  action: 'allow' | 'block' | 'drop_label'
  metric_pattern: string
  metric_regex: boolean
  match_label_key: string
  match_label_value: string
  match_label_value_regex: boolean
  drop_label_pattern: string
  drop_label_regex: boolean
  expected_policy_revision?: string
}

export interface MetricFirewallSample {
  metric_name: string
  service_name?: string
  labels?: Record<string, string>
}

export interface MetricFirewallOutcome {
  labels: Record<string, string> | null
  matched_rules: string[]
}

export interface MetricFirewallPreviewResult {
  policy_revision: string
  sampled: number
  duplicates: number
  changed: number
  blocked: number
  output_identities: number
  rows: Array<{
    input: MetricFirewallSample
    current: MetricFirewallOutcome
    proposed: MetricFirewallOutcome
    collision_id: number | null
  }>
  collisions: Array<{
    id: number
    identity: Record<string, string>
    series_count: number
    introduced: boolean
  }>
}

// ── Audit log (admin-only, tamper-evident) ──

export type AuditActorType = 'user' | 'system' | 'api_key' | 'anonymous'
export type AuditOutcome = 'success' | 'failure'

export interface AuditEvent {
  id: string
  seq: number
  /** RFC3339 timestamp string. */
  timestamp: string
  tenant_id: string
  actor_id: string
  actor_name: string
  actor_type: AuditActorType
  /** e.g. "user.create", "tenant.auth_required_change". */
  action: string
  resource_type: string
  resource_id: string
  outcome: AuditOutcome
  ip_address: string
  user_agent: string
  request_id: string
  /** JSON-encoded string (before/after diff). */
  changes: string
  description: string
  /** JSON-encoded string. */
  metadata: string
  prev_hash: string
  hash: string
}

export interface AuditListResponse {
  events: AuditEvent[]
  limit: number
  offset: number
  total?: number
}

export interface AuditQueryParams {
  from?: string
  to?: string
  actor?: string
  action?: string
  resource_type?: string
  outcome?: string
  tenant_id?: string
  q?: string
  limit?: number
  offset?: number
}

export interface AuditVerifyResponse {
  intact: boolean
  checked: number
  first_broken_seq: number | null
}

export type LlmProviderKind = 'openai' | 'anthropic' | 'openrouter' | 'bedrock' | 'openai_compatible'

export interface LlmProviderRouting {
  allowed_providers: string[]
  provider_order: string[]
  allow_fallbacks: boolean
  zero_data_retention: boolean
  data_collection: 'allow' | 'deny'
  region: string
}

export interface LlmProvider {
  id: string
  name: string
  kind: LlmProviderKind
  base_url: string
  key_configured: boolean
  key_hint: string
  routing: LlmProviderRouting
  enabled: boolean
  created_at: string
  updated_at: string
}

export interface LlmProviderInput {
  name: string
  kind: LlmProviderKind
  base_url: string
  api_key: string
  routing: LlmProviderRouting
  enabled: boolean
}

export interface LlmModel {
  id: string
  tenant_id: string
  provider_id: string
  name: string
  model_id: string
  reasoning: string[]
  enabled: boolean
  created_at: string
  updated_at: string
}

export interface LlmModelInput {
  provider_id: string
  name: string
  model_id: string
  reasoning: string[]
  enabled: boolean
}

export interface SreAgentModelOption {
  id: string
  name: string
  model_id: string
  provider: string
  provider_kind: LlmProviderKind
  reasoning: string[]
}

// ── Incident notebooks ──

/** When a notebook query cell looks; resolved against the incident window. */
export type NotebookCellTime =
  | { mode: 'inherit' }
  | { mode: 'absolute'; from: string; to: string }
  | { mode: 'relative'; offset_from_min: number; offset_to_min: number }
  | { mode: 'live'; minutes: number }

export type NotebookCellType = 'note' | 'logs' | 'spans' | 'panel' | 'promql'

export interface NotebookCell {
  id: string
  notebook_id: string
  position: number
  cell_type: NotebookCellType
  title: string
  body: string
  /** logs/spans: `{ search }`; panel: a WidgetQueryConfig (its widget_type lives in display_config). */
  query_config: Record<string, unknown>
  time: NotebookCellTime
  display_config: Record<string, unknown>
  author_id: string
  author_name: string
  created_at: string
  updated_at: string
}

export interface Notebook {
  id: string
  name: string
  description: string
  owner_id: string
  owner_name: string
  visibility: 'private' | 'tenant'
  status: 'open' | 'resolved'
  incident_start: string
  /** Empty while the incident is ongoing. */
  incident_end: string
  tags: string[]
  created_at: string
  updated_at: string
}

export interface NotebookWithCells extends Notebook {
  cells: NotebookCell[]
}

/** A cell copied from another view by "Add to notebook", pinned to that view's range. */
export interface NotebookCellDraft extends Pick<NotebookCell, 'cell_type' | 'title' | 'query_config'> {
  display_config?: Record<string, unknown>
  from: string
  to: string
}
