<script setup lang="ts">
import { ref, onMounted, computed, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useApi } from '../composables/useApi'
import { useAuth } from '../composables/useAuth'
import { useTenant } from '../composables/useTenant'
import ReportRefresh from '../components/ReportRefresh.vue'
import EmptyState from '../components/EmptyState.vue'
import DataTable from '../components/DataTable.vue'
import { TimeSeriesPanel, type TimeSeriesPanelSeries } from '../components/panels'
import type {
  UsageResponse, UsageEntry, UnusedMetric, CardinalityEntry,
  LabelBreakdownResponse, LabelCardinality, UsageMeteringSummary,
  UsageMeteringBreakdown, UsageMeteringTenantBreakdown, UsageMeteringTenantsResponse, StatsResponse,
  PartitionStorage, TimeDomain,
} from '../types'

const api = useApi()
const route = useRoute()
const router = useRouter()
const { isAdmin } = useAuth()
const { activeTenantName, tenants, loaded: tenantsLoaded, loadTenants } = useTenant()

const usage = ref<UsageResponse | null>(null)
const loadingUsage = ref(false)
const loadError = ref('')
const metering = ref<UsageMeteringSummary | null>(null)
const meteringBreakdown = ref<UsageMeteringBreakdown | null>(null)
const tenantMeteringBreakdown = ref<UsageMeteringTenantBreakdown | null>(null)
const tenantRanking = ref<UsageMeteringTenantsResponse | null>(null)
const stats = ref<StatsResponse | null>(null)
const statsFailed = ref(false)
const ingestBuffer = ref<{ backend: string; pending_bytes: number; pending_count: number; max_bytes: number; used_pct: number; oldest_age_secs: number; committed_total: number } | null>(null)
const showStorage = ref(false)
const showPartitions = ref(false)
const partitions = ref<PartitionStorage[]>([])
const partitionsNow = ref(0)
const loadingPartitions = ref(false)
const partitionsLoaded = ref(false)
const partitionsError = ref('')
const expandedCold = ref<Record<string, boolean>>({})

const daysBack = ref(30)
const selectedTimeDomain = ref<TimeDomain>()
const allTenantsValue = '__all__'
const selectedUsageTenant = ref(isAdmin.value ? allTenantsValue : activeTenantName.value)
let usageRequestId = 0

const usageSectionKeys = ['overview', 'ingest', 'metrics', 'apm', 'logs'] as const
type UsageSection = typeof usageSectionKeys[number]
const activeUsageSection = computed<UsageSection>(() => {
  const tab = String(route.params.tab || '')
  if (tab === 'cardinality' || tab === 'unused') return 'metrics'
  return usageSectionKeys.includes(tab as UsageSection) ? tab as UsageSection : 'overview'
})

function selectUsageSection(section: UsageSection) {
  router.push({
    name: 'usage',
    params: { tab: section === 'overview' ? undefined : section },
    query: route.query,
  })
}

const dayPresets = [7, 14, 30, 60, 90]

// Cardinality drill-down state
const cardinalitySection = ref<HTMLElement>()
const unusedSection = ref<HTMLElement>()
const expandedMetric = ref<string | null>(null)
const labelBreakdown = ref<LabelBreakdownResponse | null>(null)
const loadingBreakdown = ref(false)
const breakdownFailed = ref(false)
let labelRequest = 0

onMounted(async () => {
  if (isAdmin.value && !tenantsLoaded.value) await loadTenants()
  selectedUsageTenant.value = isAdmin.value ? allTenantsValue : activeTenantName.value
  reloadUsage()
})

watch(activeUsageSection, () => {
  if (route.name === 'usage' && reports) loadUsage()
})

function selectedUsageScope() {
  return selectedUsageTenant.value === allTenantsValue
    ? { global: true }
    : selectedUsageTenant.value !== activeTenantName.value
      ? { tenant_id: selectedUsageTenant.value }
      : {}
}

// Share pending and successful reads across tabs. A failed report can retry on the next visit.
function shareReport<T>(load: () => Promise<T>) {
  let report: Promise<T> | undefined
  return () => report ??= load().catch(error => {
    report = undefined
    throw error
  })
}

function createUsageReports() {
  const to = new Date()
  const days = daysBack.value
  const from = new Date(to.getTime() - days * 86400000)
  const range = { from: from.toISOString(), to: to.toISOString() }
  const scope = selectedUsageScope()
  const interval = ingestInterval.value
  selectedTimeDomain.value = { from: from.getTime() / 1000, to: to.getTime() / 1000 }
  return {
    signal: shareReport(() => api.getUsage({ days, limit: 200, ...scope })),
    summary: shareReport(() => api.getUsageMeteringSummary({ ...range, ...scope })),
    breakdown: shareReport(() => api.getUsageMeteringBreakdown({ ...range, ...scope, interval })),
    tenants: shareReport(() => api.getUsageMeteringTenantBreakdown({ ...range, interval })),
    ranking: shareReport(() => api.getUsageMeteringTenants({ ...range, limit: 25 })),
  }
}

let reports: ReturnType<typeof createUsageReports> | undefined
async function loadUsage() {
  const requestId = ++usageRequestId
  loadingUsage.value = true
  loadError.value = ''
  const overview = activeUsageSection.value === 'overview'
  const ingest = activeUsageSection.value === 'ingest'
  const global = selectedUsageTenant.value === allTenantsValue
  if (overview) {
    if (!stats.value) loadStats()
    if (isAdmin.value && !ingestBuffer.value) loadIngestBuffer()
  }
  reports ??= createUsageReports()
  // Metering endpoints may be unavailable during a rolling backend deployment.
  const [signalResult, ingestResult, breakdownResult, tenantBreakdownResult, rankingResult] = await Promise.allSettled([
    reports.signal(),
    reports.summary(),
    ingest || (overview && !global) ? reports.breakdown() : null,
    overview && global ? reports.tenants() : null,
    ingest && isAdmin.value && global ? reports.ranking() : null,
  ])

  if (requestId !== usageRequestId) return

  if (signalResult.status === 'fulfilled') {
    usage.value = signalResult.value
  } else {
    usage.value = null
    loadError.value = signalResult.reason?.message || 'Unable to load signal usage.'
  }
  metering.value = ingestResult.status === 'fulfilled' ? ingestResult.value : null
  meteringBreakdown.value = breakdownResult.status === 'fulfilled' ? breakdownResult.value : null
  tenantMeteringBreakdown.value = tenantBreakdownResult.status === 'fulfilled' ? tenantBreakdownResult.value : null
  tenantRanking.value = rankingResult.status === 'fulfilled' ? rankingResult.value : null
  loadingUsage.value = false
}

function reloadUsage() {
  reports = undefined
  usage.value = null
  metering.value = null
  meteringBreakdown.value = null
  tenantMeteringBreakdown.value = null
  tenantRanking.value = null
  labelRequest++
  expandedMetric.value = null
  labelBreakdown.value = null
  loadUsage()
}

function refresh() {
  stats.value = null
  ingestBuffer.value = null
  partitionsLoaded.value = false
  showPartitions.value = false
  expandedCold.value = {}
  reloadUsage()
}

function selectDays(d: number) {
  if (daysBack.value === d) return
  daysBack.value = d
  reloadUsage()
}

async function loadStats() {
  // Use the API's one-hour snapshot. Usage lookbacks can exceed the interactive query limit.
  statsFailed.value = false
  try {
    stats.value = await api.getStats({})
  } catch {
    statsFailed.value = true
  }
}

async function loadIngestBuffer() {
  try { ingestBuffer.value = await api.getIngestBuffer() } catch { ingestBuffer.value = null }
}

async function loadPartitions() {
  loadingPartitions.value = true
  partitionsError.value = ''
  try {
    const result = await api.getStoragePartitions()
    partitions.value = result.partitions
    partitionsNow.value = result.now
    partitionsLoaded.value = true
  } catch {
    partitionsError.value = 'Could not load storage partitions.'
  } finally {
    loadingPartitions.value = false
  }
}

function togglePartitions() {
  showPartitions.value = !showPartitions.value
  if (showPartitions.value && !partitionsLoaded.value) loadPartitions()
}

function toggleCold(signal: string) {
  expandedCold.value[signal] = !expandedCold.value[signal]
}

async function toggleMetric(metric: string) {
  const request = ++labelRequest
  expandedMetric.value = expandedMetric.value === metric ? null : metric
  labelBreakdown.value = null
  if (!expandedMetric.value) return
  loadingBreakdown.value = true
  breakdownFailed.value = false
  try {
    const result = await api.getLabelBreakdown(metric, selectedUsageScope())
    if (request === labelRequest) labelBreakdown.value = result
  } catch {
    if (request === labelRequest) breakdownFailed.value = true
  } finally {
    if (request === labelRequest) loadingBreakdown.value = false
  }
}

const usageList = computed<UsageEntry[]>(() => usage.value?.usage ?? [])
const usageTenantOptions = computed(() => {
  const names = new Set(tenants.value.map(tenant => tenant.name))
  names.add(activeTenantName.value)
  return [...names].sort((a, b) => a.localeCompare(b))
})
const selectedUsageTenantLabel = computed(() => selectedUsageTenant.value === allTenantsValue
  ? 'All tenants'
  : selectedUsageTenant.value)
const isGlobalUsageScope = computed(() => selectedUsageTenant.value === allTenantsValue)
const usageGroups = computed(() => [
  {
    key: 'metric', section: 'metrics' as const,
    label: 'Metrics',
    description: 'Metric names queried during this window, including the source and query frequency.',
    entries: usageList.value.filter(row => row.signal_type === 'metric'),
  },
  {
    key: 'span', section: 'apm' as const,
    label: 'APM spans',
    description: 'Application traces explored during this window, grouped by the signal name being queried.',
    entries: usageList.value.filter(row => row.signal_type === 'span'),
  },
  {
    key: 'log', section: 'logs' as const,
    label: 'Logs',
    description: 'Log searches made during this window, including query frequency, latency, and returned rows.',
    entries: usageList.value.filter(row => row.signal_type === 'log'),
  },
])
const unusedList = computed<UnusedMetric[]>(() => usage.value?.unused ?? [])
const cardinalityList = computed<CardinalityEntry[]>(() => usage.value?.cardinality ?? [])
const totalTracked = computed(() => usage.value?.total ?? 0)
const totalSeries = computed(() => cardinalityList.value.reduce((sum, c) => sum + c.series_count, 0))
const activeUsageGroup = computed(() => usageGroups.value.find(group => group.section === activeUsageSection.value))

const totalDisk = computed(() => stats.value?.storage.reduce((sum, table) => sum + table.bytes_on_disk, 0) ?? 0)
const totalRows = computed(() => stats.value?.storage.reduce((sum, table) => sum + table.total_rows, 0) ?? 0)
const totalCompressed = computed(() => stats.value?.storage.reduce((sum, table) => sum + table.compressed_bytes, 0) ?? 0)
const totalUncompressed = computed(() => stats.value?.storage.reduce((sum, table) => sum + table.uncompressed_bytes, 0) ?? 0)
const overallCompression = computed(() => totalCompressed.value > 0
  ? `${(totalUncompressed.value / totalCompressed.value).toFixed(1)}x`
  : '—')
const objectStoreEnabled = computed(() => stats.value?.object_store_enabled ?? false)
const totalLocal = computed(() => stats.value?.storage.reduce((sum, table) => sum + (table.bytes_local ?? 0), 0) ?? 0)
const totalObjectStore = computed(() => stats.value?.storage.reduce((sum, table) => sum + (table.bytes_object_store ?? 0), 0) ?? 0)
const localPct = computed(() => {
  const total = totalLocal.value + totalObjectStore.value
  return total > 0 ? (totalLocal.value / total) * 100 : 100
})
const partitionGroups = computed(() => {
  const groups: Record<string, PartitionStorage[]> = {}
  for (const partition of partitions.value) (groups[partition.signal] ??= []).push(partition)
  return ['logs', 'traces', 'metrics', 'other'].filter(signal => groups[signal]?.length).map(signal => {
    const rows = groups[signal]!.slice().sort((a, b) => b.partition.localeCompare(a.partition))
    const hot = rows.filter(row => row.tier !== 'cold')
    const cold = rows.filter(row => row.tier === 'cold')
    const bytesLocal = rows.reduce((sum, row) => sum + row.bytes_local, 0)
    const bytesCold = rows.reduce((sum, row) => sum + row.bytes_object_store, 0)
    const total = bytesLocal + bytesCold
    const deleteTimes = cold.map(row => row.delete_at).filter((time): time is number => !!time)
    return {
      signal, rows, hot, cold, bytesLocal, bytesCold,
      partitionCount: rows.length,
      moveAfter: rows[0]!.move_after_days,
      retention: rows[0]!.retention_days,
      localPct: total > 0 ? (bytesLocal / total) * 100 : 100,
      coldDeleteMin: deleteTimes.length ? Math.min(...deleteTimes) : undefined,
      coldDeleteMax: deleteTimes.length ? Math.max(...deleteTimes) : undefined,
    }
  })
})

const ingestSignals = computed(() => Object.entries(metering.value?.signals ?? {})
  .map(([signal, counts]) => ({ signal, ...counts }))
  .sort((a, b) => b.bytes_count - a.bytes_count))
const usageNavigation = [
  { key: 'overview', label: 'Overview' },
  { key: 'ingest', label: 'Ingest' },
  { key: 'metrics', label: 'Metrics' },
  { key: 'apm', label: 'APM' },
  { key: 'logs', label: 'Logs' },
] as const
const snapshot = computed(() => {
  const data = stats.value
  if (!data) return []
  return [
    { name: 'Metrics', count: data.metrics.total_datapoints, rate: data.metrics.datapoints_per_sec, today: data.metrics.datapoints_today, bytes: data.usage?.metrics?.bytes_count },
    { name: 'Spans', count: data.spans.total_events, rate: data.spans.events_per_sec, today: data.spans.events_today, bytes: data.usage?.traces?.bytes_count },
    { name: 'Logs', count: data.logs.total_events, rate: data.logs.events_per_sec, today: data.logs.events_today, bytes: data.usage?.logs?.bytes_count },
  ]
})
const byTenant = computed(() => activeUsageSection.value === 'overview' && isGlobalUsageScope.value)
const timelineFailed = computed(() => byTenant.value
  ? !tenantMeteringBreakdown.value
  : !meteringBreakdown.value || (activeUsageSection.value === 'ingest' && !metering.value))
const ingestChartSeries = computed<TimeSeriesPanelSeries[]>(() => ingestSignals.value.flatMap(signal => {
  const points = (meteringBreakdown.value?.buckets ?? []).flatMap(bucket => {
    const timestamp = new Date(bucket.timestamp).getTime() / 1000
    return Number.isFinite(timestamp)
      ? [[timestamp, bucket.signals[signal.signal]?.bytes_count ?? 0] as [number, number]]
      : []
  })
  return points.length ? [{
    name: signalLabel(signal.signal),
    color: signalColor(signal.signal),
    points,
  }] : []
}))
const ingestInterval = computed(() => daysBack.value > 31 ? 'day' : 'hour')
const ingestBucketSeconds = computed(() => ingestInterval.value === 'day' ? 86_400 : 3_600)
const tenantSeriesColors = ['#2f6fec', '#e2884d', '#4caf7c', '#9c6ade', '#d4605a', '#47a3a3', '#c45ea0', '#7c8ea0']
const overviewIngestSeries = computed<TimeSeriesPanelSeries[]>(() => {
  if (!isGlobalUsageScope.value) {
    const points = (meteringBreakdown.value?.buckets ?? []).flatMap(bucket => {
      const timestamp = new Date(bucket.timestamp).getTime() / 1000
      const bytes = Object.values(bucket.signals).reduce((sum, signal) => sum + signal.bytes_count, 0)
      return Number.isFinite(timestamp) ? [[timestamp, bytes] as [number, number]] : []
    })
    return points.length ? [{
      name: selectedUsageTenantLabel.value,
      color: tenantSeriesColors[0]!,
      points,
    }] : []
  }

  const totals = new Map<string, number>()
  for (const bucket of tenantMeteringBreakdown.value?.buckets ?? []) {
    for (const [tenantId, counts] of Object.entries(bucket.tenants)) {
      totals.set(tenantId, (totals.get(tenantId) ?? 0) + counts.bytes_count)
    }
  }

  return [...totals.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([tenantId], index) => ({
      name: tenantId,
      color: tenantSeriesColors[index % tenantSeriesColors.length]!,
      points: (tenantMeteringBreakdown.value?.buckets ?? []).flatMap(bucket => {
        const timestamp = new Date(bucket.timestamp).getTime() / 1000
        return Number.isFinite(timestamp)
          ? [[timestamp, bucket.tenants[tenantId]?.bytes_count ?? 0] as [number, number]]
          : []
      }),
    }))
})

const timeline = computed(() => {
  const series = activeUsageSection.value === 'overview' ? overviewIngestSeries.value : ingestChartSeries.value
  let peak = 0
  for (const row of series) for (const [, bytes] of row.points) peak = Math.max(peak, bytes)
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  const index = Math.min(units.length - 1, Math.floor(Math.log2(Math.max(1, peak)) / 10))
  return {
    unit: units[index]!,
    series: index === 0 ? series : series.map(row => ({
      ...row,
      points: row.points.map(([time, bytes]): [number, number] => [time, bytes / 1024 ** index]),
    })),
  }
})

function formatBytes(bytes: number): string {
  if (bytes >= 1099511627776) return `${(bytes / 1099511627776).toFixed(2)} TiB`
  if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(2)} GiB`
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MiB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${bytes} B`
}

function formatCount(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return n.toLocaleString()
}

function formatRate(rate: number): string {
  if (rate >= 1000) return `${(rate / 1000).toFixed(1)}k/s`
  if (rate >= 1) return `${rate.toFixed(1)}/s`
  if (rate >= 0.01) return `${rate.toFixed(2)}/s`
  return `${rate.toFixed(3)}/s`
}

function formatQueryDuration(value: number | null | undefined): string {
  if (value == null) return '—'
  if (value >= 1000) return `${(value / 1000).toFixed(value >= 10_000 ? 1 : 2)}s`
  return `${Math.round(value)}ms`
}

function formatQueryResults(value: number | null | undefined): string {
  if (value == null) return '—'
  return formatCount(Math.round(value))
}

function compressionRatio(row: { compressed_bytes: number; uncompressed_bytes: number }): string {
  return row.compressed_bytes > 0 ? `${(row.uncompressed_bytes / row.compressed_bytes).toFixed(1)}x` : '—'
}

function untilLabel(epoch?: number): string {
  if (!epoch) return '—'
  const now = partitionsNow.value || Math.floor(Date.now() / 1000)
  let seconds = epoch - now
  if (seconds <= 0) return 'due'
  const days = Math.floor(seconds / 86400)
  seconds -= days * 86400
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  if (days) return `in ${days}d${hours ? ` ${hours}h` : ''}`
  if (hours) return `in ${hours}h${minutes ? ` ${minutes}m` : ''}`
  return `in ${minutes}m`
}

function tierLabel(tier: string): string {
  return tier === 'cold' ? 'S3' : tier === 'mixed' ? 'local + S3' : 'local'
}

function signalLabel(signal: string): string {
  return signal === 'rum' ? 'RUM' : signal.charAt(0).toUpperCase() + signal.slice(1)
}

function signalColor(signal: string): string {
  return signal === 'metrics' ? 'var(--ok)' : signal === 'logs' ? '#5b8dd9' : signal === 'traces' ? 'var(--method-patch)' : 'var(--warning)'
}

const breakdownTotal = computed(() => {
  if (!labelBreakdown.value) return 0
  return labelBreakdown.value.labels.reduce((s, l) => s + l.unique_values, 0)
})

function formatDate(ts: string): string {
  const ms = parseInt(ts, 10)
  if (isNaN(ms)) return ts
  const diff = Date.now() - ms
  if (diff < 0) return 'just now'
  if (diff < 60_000) return 'just now'
  if (diff < 3_600_000) return Math.floor(diff / 60_000) + 'm ago'
  if (diff < 86_400_000) return Math.floor(diff / 3_600_000) + 'h ago'
  return Math.floor(diff / 86_400_000) + 'd ago'
}

function cardinalityPct(count: number): number {
  const max = cardinalityList.value[0]?.series_count || 1
  return Math.min(100, (count / max) * 100)
}

function labelShare(label: LabelCardinality): number {
  if (!breakdownTotal.value) return 0
  return (label.unique_values / breakdownTotal.value) * 100
}
</script>

<template>
  <div class="report-page usage-view">
    <header class="report-header">
      <h1>Usage</h1>
      <div class="report-controls">
        <select v-if="isAdmin" v-model="selectedUsageTenant" aria-label="Ingest tenant" @change="reloadUsage">
          <option :value="allTenantsValue">All tenants</option>
          <option v-for="name in usageTenantOptions" :key="name" :value="name">{{ name }}</option>
        </select>
        <div class="usage-lookback" role="group" aria-label="Lookback">
          <button v-for="d in dayPresets" :key="d" :aria-pressed="daysBack === d" @click="selectDays(d)">{{ d }}d</button>
        </div>
        <ReportRefresh :disabled="loadingUsage" @click="refresh" />
      </div>
      <p class="report-summary">{{ selectedUsageTenantLabel }} · Last {{ daysBack }} days<template v-if="usage"> · {{ totalTracked.toLocaleString() }} tracked signals</template></p>
    </header>
    <div class="report-panel">
      <div class="report-bar">
        <nav class="report-tabs usage-subnav" aria-label="Usage sections">
          <button v-for="item in usageNavigation" :key="item.key" class="usage-subnav-item"
            :class="{ active: activeUsageSection === item.key }"
            :aria-current="activeUsageSection === item.key ? 'page' : undefined" @click="selectUsageSection(item.key)">
            <span class="usage-subnav-label">{{ item.label }}</span>
          </button>
        </nav>
        <RouterLink v-if="isAdmin" class="report-link" :to="{ name: 'capacity' }">Capacity <span aria-hidden="true">→</span></RouterLink>
      </div>
      <EmptyState v-if="loadError" tone="error" icon="!" title="Signal usage unavailable" :description="loadError" compact>
        <template #action><button class="report-button" @click="reloadUsage">Retry</button></template>
      </EmptyState>
      <EmptyState v-if="loadingUsage" tone="loading" title="Loading usage…" compact />
      <template v-else>
        <section v-if="activeUsageSection === 'overview' || activeUsageSection === 'ingest'" class="ingest-board">
          <div class="usage-timeline">
            <TimeSeriesPanel
              :class="activeUsageSection === 'overview' ? 'usage-overview-ingest-panel' : 'ingest-timeline-panel'"
              :title="byTenant ? 'Ingestion by tenant' : activeUsageSection === 'ingest' ? 'Ingestion by signal' : 'Ingestion over time'"
              description="Volume received in each interval. Hover over the chart to inspect a specific interval."
              :range-label="ingestInterval === 'hour' ? 'Hourly' : 'Daily'"
              :series="timeline.series" :bucket-seconds="ingestBucketSeconds" :time-domain="selectedTimeDomain"
              :unit="timeline.unit" display-mode="stacked-bars"
              :error="timelineFailed ? 'Ingestion history unavailable.' : null"
              empty-title="No ingestion in this window" empty-message="Try a wider time range or another tenant."
            />
            <section v-if="metering" class="usage-volume" aria-label="Volume by signal">
              <h2>Ingested</h2>
              <div class="usage-total">
                <strong>{{ formatBytes(metering.totals.bytes_count) }}</strong>
                <span>{{ formatCount(metering.totals.events_count) }} events</span>
              </div>
              <div v-for="row in ingestSignals" :key="row.signal" class="usage-signal">
                <div><strong>{{ signalLabel(row.signal) }}</strong><span>{{ formatCount(row.events_count) }} events</span><span class="report-number">{{ formatBytes(row.bytes_count) }}</span></div>
                <span class="report-track" aria-hidden="true"><span :style="{ width: row.bytes_count / Math.max(1, metering.totals.bytes_count) * 100 + '%', background: signalColor(row.signal) }"></span></span>
              </div>
              <p v-if="!ingestSignals.length">No signal breakdown available.</p>
            </section>
            <EmptyState v-else title="Ingest totals unavailable" compact />
          </div>
          <p v-if="timelineFailed || !metering" class="report-note">Some ingest data couldn’t be loaded. <button class="report-action" @click="reloadUsage">Retry</button></p>
        </section>

        <section v-if="activeUsageSection === 'ingest' && isAdmin && isGlobalUsageScope" class="tenant-ranking-section">
          <div class="report-intro"><h2>Ingestion by tenant</h2><p>Up to 25 tenants by bytes received during the selected window.</p></div>
          <DataTable v-if="tenantRanking?.tenants.length" class="tenant-ranking-table" bare>
            <thead><tr><th>Tenant</th><th class="num">Events</th><th class="num">Ingested</th><th>Signal mix</th></tr></thead>
            <tbody>
              <tr v-for="tenant in tenantRanking.tenants" :key="tenant.tenant_id">
                <td><strong>{{ tenant.tenant_id }}</strong></td>
                <td class="num" data-label="Events">{{ formatCount(tenant.events_count) }}</td>
                <td class="num" data-label="Ingested">{{ formatBytes(tenant.bytes_count) }}</td>
                <td><div class="tenant-mix"><span v-for="[key, counts] in Object.entries(tenant.signals).sort((a, b) => b[1].bytes_count - a[1].bytes_count)" :key="key"><i :style="{ background: signalColor(key) }"></i>{{ signalLabel(key) }} {{ formatBytes(counts.bytes_count) }}</span></div></td>
              </tr>
            </tbody>
          </DataTable>
          <EmptyState v-else-if="!tenantRanking" title="Tenant ranking unavailable" compact>
            <template #action><button class="report-button" @click="reloadUsage">Retry</button></template>
          </EmptyState>
          <p v-else class="report-note">No tenants sent data in this window.</p>
        </section>

        <template v-if="activeUsageSection === 'overview'">
          <div v-if="usage" class="query-overview">
            <div><h2>Query activity</h2><p>Last {{ daysBack }} days</p></div>
            <button v-for="group in usageGroups" :key="group.key" @click="selectUsageSection(group.section)">
              {{ group.label }} <span aria-hidden="true">→</span>
              <strong>{{ group.entries.length.toLocaleString() }} {{ group.entries.length === 1 ? 'entry' : 'entries' }}</strong>
            </button>
          </div>
          <p v-if="totalTracked > usageList.length" class="report-note">Activity shows the {{ usageList.length }} most recent signal and source pairs across all three tabs.</p>
          <EmptyState v-if="statsFailed" tone="error" icon="!" title="Collection snapshot unavailable" compact>
            <template #action><button class="report-button" @click="loadStats">Retry</button></template>
          </EmptyState>
          <section v-if="stats" class="stats-snapshot">
            <div class="report-intro">
              <h2>Collection snapshot <span>· {{ activeTenantName }}</span></h2>
              <p>Rates cover the last hour for the active tenant. Report filters don’t change this snapshot.</p>
            </div>
            <DataTable bare class="snapshot-table">
              <thead><tr><th>Signal</th><th class="num">Last hour</th><th class="num">Rate</th><th class="num">Events today</th><th class="num">Bytes today</th></tr></thead>
              <tbody>
                <tr v-for="row in snapshot" :key="row.name">
                  <td><strong>{{ row.name }}</strong><span v-if="row.name === 'Metrics'"> · {{ formatCount(stats.metrics.unique_series) }} series</span></td>
                  <td class="num" data-label="Last hour">{{ formatCount(row.count) }}</td>
                  <td class="num" data-label="Rate">{{ formatRate(row.rate) }}</td>
                  <td class="num" data-label="Events today">{{ row.today == null ? '—' : formatCount(row.today) }}</td>
                  <td class="num" data-label="Bytes today">{{ row.bytes == null ? '—' : formatBytes(row.bytes) }}</td>
                </tr>
              </tbody>
            </DataTable>
            <div class="storage-summary">
              <button class="report-action" :aria-expanded="showStorage" @click="showStorage = !showStorage">Storage details <span aria-hidden="true">{{ showStorage ? '▾' : '▸' }}</span></button>
              <strong>{{ formatBytes(totalDisk) }}</strong>
              <span>{{ formatCount(totalRows) }} rows · {{ stats.storage.length }} tables · {{ overallCompression }} compression</span>
              <span v-if="objectStoreEnabled">{{ formatBytes(totalLocal) }} local · {{ formatBytes(totalObjectStore) }} object store</span>
              <span v-else>Local storage</span>
            </div>
            <Transition name="usage-expand">
              <div v-if="showStorage" class="storage-detail-panel">
                <div class="tier-summary">
                  <div class="tier-summary-head"><span class="tier-summary-title">Storage tiers</span><span class="mono tier-summary-note">{{ objectStoreEnabled ? 'object store enabled' : 'object-store tiering not configured' }}</span></div>
                  <div class="tier-bar"><div class="tier-seg tier-seg-local" :style="{ width: `${localPct}%` }"></div><div v-if="objectStoreEnabled" class="tier-seg tier-seg-object" :style="{ width: `${100 - localPct}%` }"></div></div>
                  <div class="tier-legend"><span><i class="tier-dot tier-dot-local"></i>local {{ formatBytes(totalLocal) }} · {{ localPct.toFixed(1) }}%</span><span v-if="objectStoreEnabled"><i class="tier-dot tier-dot-object"></i>object store {{ formatBytes(totalObjectStore) }} · {{ (100 - localPct).toFixed(1) }}%</span></div>
                </div>
                <div class="storage-table-wrap">
                  <DataTable class="storage-table" bare><thead><tr><th>Table</th><th>Rows</th><th>Disk</th><th>Compressed</th><th>Uncompressed</th><th>Ratio</th></tr></thead><tbody>
                    <tr v-for="table in stats.storage" :key="table.table_name"><td class="mono">{{ table.table_name }}</td><td data-label="Rows" class="mono">{{ formatCount(table.total_rows) }}</td><td data-label="Disk" class="mono">{{ formatBytes(table.bytes_on_disk) }}</td><td data-label="Compressed" class="mono">{{ formatBytes(table.compressed_bytes) }}</td><td data-label="Uncompressed" class="mono">{{ formatBytes(table.uncompressed_bytes) }}</td><td data-label="Ratio" class="mono">{{ compressionRatio(table) }}</td></tr>
                    <tr class="storage-total"><td>Total</td><td data-label="Rows" class="mono">{{ formatCount(totalRows) }}</td><td data-label="Disk" class="mono">{{ formatBytes(totalDisk) }}</td><td data-label="Compressed" class="mono">{{ formatBytes(totalCompressed) }}</td><td data-label="Uncompressed" class="mono">{{ formatBytes(totalUncompressed) }}</td><td data-label="Ratio" class="mono">{{ overallCompression }}</td></tr>
                  </tbody></DataTable>
                </div>
                <button v-if="isAdmin" type="button" class="partition-toggle" :aria-expanded="showPartitions" @click="togglePartitions"><span :class="{ rotated: showPartitions }">⌄</span>Partitions · local vs object store and retention timing</button>
                <div v-if="isAdmin && showPartitions" class="partition-panel">
                  <div v-if="loadingPartitions" class="partition-message mono">Loading partitions…</div>
                  <div v-else-if="partitionsError" class="partition-message mono">{{ partitionsError }}</div>
                  <div v-else-if="!partitionGroups.length" class="partition-message mono">No partitions reported.</div>
                  <template v-else>
                    <div v-for="group in partitionGroups" :key="group.signal" class="partition-group">
                      <div class="partition-group-head"><b>{{ group.signal }}</b><span class="mono">{{ group.partitionCount }} partitions · move {{ group.moveAfter }}d · keep {{ group.retention }}d</span></div>
                      <div class="tier-bar"><div class="tier-seg tier-seg-local" :style="{ width: `${group.localPct}%` }"></div><div class="tier-seg tier-seg-object" :style="{ width: `${100 - group.localPct}%` }"></div></div>
                      <div class="partition-tier-legend mono">local {{ formatBytes(group.bytesLocal) }} · S3 {{ formatBytes(group.bytesCold) }} · {{ group.cold.length }} cold</div>
                      <div v-if="group.hot.length" class="partition-table-wrap"><DataTable class="storage-table partition-table" bare><thead><tr><th>Partition</th><th>Local</th><th>Object store</th><th>Tier</th><th>Moves</th><th>Deletes</th></tr></thead><tbody><tr v-for="partition in group.hot" :key="partition.table + partition.partition"><td class="mono">{{ partition.partition }}</td><td data-label="Local" class="mono">{{ partition.bytes_local ? formatBytes(partition.bytes_local) : '—' }}</td><td data-label="Object store" class="mono">{{ partition.bytes_object_store ? formatBytes(partition.bytes_object_store) : '—' }}</td><td data-label="Tier"><span class="tier-pill" :class="`tier-pill-${partition.tier}`">{{ tierLabel(partition.tier) }}</span></td><td data-label="Moves" class="mono">{{ untilLabel(partition.move_at_estimate) }}</td><td data-label="Deletes" class="mono">{{ untilLabel(partition.delete_at) }}</td></tr></tbody></DataTable></div>
                      <button v-if="group.cold.length" type="button" class="cold-summary" :aria-expanded="!!expandedCold[group.signal]" @click="toggleCold(group.signal)"><span :class="{ rotated: expandedCold[group.signal] }">⌄</span><span class="mono">{{ group.cold.length }} partitions on S3 ({{ formatBytes(group.bytesCold) }})</span><span class="mono">deleting {{ untilLabel(group.coldDeleteMin) }} … {{ untilLabel(group.coldDeleteMax) }}</span></button>
                      <div v-if="expandedCold[group.signal]" class="cold-list"><div v-for="partition in group.cold" :key="partition.table + partition.partition" class="cold-row mono"><span>{{ partition.partition }}</span><span>{{ formatBytes(partition.bytes_object_store) }}</span><span>{{ untilLabel(partition.delete_at) }}</span></div></div>
                    </div>
                  </template>
                </div>
              </div>
            </Transition>
            <div class="ingest-status" v-if="isAdmin && ingestBuffer">
              <strong>Ingest buffer</strong>
              <span>{{ ingestBuffer.backend }}</span>
              <template v-if="ingestBuffer.pending_count">
                <span>{{ ingestBuffer.pending_count.toLocaleString() }} pending · {{ formatBytes(ingestBuffer.pending_bytes) }} / {{ formatBytes(ingestBuffer.max_bytes) }} ({{ ingestBuffer.used_pct.toFixed(1) }}%)</span>
                <span>Oldest {{ Math.round(ingestBuffer.oldest_age_secs) }}s</span>
              </template>
              <span v-else>Empty</span>
            </div>
          </section>
        </template>

        <section v-if="usage && activeUsageGroup" class="usage-section usage-section--signal">
          <div class="report-intro">
            <h2>{{ activeUsageGroup.key === 'metric' ? 'Queried metrics' : activeUsageGroup.key === 'log' ? 'Log searches' : 'APM queries' }}</h2>
            <p>{{ activeUsageGroup.description }}</p>
            <p v-if="totalTracked > usageList.length">Showing matches from the latest {{ usageList.length }} of {{ totalTracked.toLocaleString() }} tracked signals across all types.</p>
            <div v-if="activeUsageSection === 'metrics'" class="metric-jumps">
              <button class="report-action" @click="cardinalitySection?.scrollIntoView()">Cardinality · {{ formatCount(totalSeries) }} series ↓</button>
              <button class="report-action" @click="unusedSection?.scrollIntoView()">Unused metrics · {{ unusedList.length }} ↓</button>
            </div>
          </div>
          <DataTable v-if="activeUsageGroup.entries.length" class="usage-table" :class="{ 'log-table': activeUsageGroup.key === 'log' }" bare>
            <thead>
              <tr>
                <th>Signal name</th><th>Source</th><th>Last queried</th>
                <th v-if="activeUsageGroup.key === 'log'">Query time</th>
                <th v-if="activeUsageGroup.key === 'log'">Results returned</th>
                <th class="num">Queries</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in activeUsageGroup.entries" :key="row.signal_name + ':' + row.source">
                <td class="signal-name">{{ row.signal_name }}</td>
                <td data-label="Source">{{ row.source }}</td>
                <td data-label="Last queried">{{ formatDate(row.last_queried_at) }}</td>
                <td v-if="activeUsageGroup.key === 'log'" data-label="Query time">
                  <div v-if="row.query_samples" class="query-stat-range">
                    <strong>{{ formatQueryDuration(row.avg_duration_ms) }} avg</strong>
                    <span>{{ formatQueryDuration(row.low_duration_ms) }} – {{ formatQueryDuration(row.high_duration_ms) }}</span>
                  </div>
                  <span v-else>—</span>
                </td>
                <td v-if="activeUsageGroup.key === 'log'" data-label="Results returned">
                  <div v-if="row.query_samples" class="query-stat-range">
                    <strong>{{ formatQueryResults(row.avg_result_rows) }} avg</strong>
                    <span>{{ formatQueryResults(row.low_result_rows) }} – {{ formatQueryResults(row.high_result_rows) }}</span>
                  </div>
                  <span v-else>—</span>
                </td>
                <td class="num" data-label="Queries">{{ row.query_count.toLocaleString() }}</td>
              </tr>
            </tbody>
          </DataTable>
          <EmptyState v-else title="No matching query activity" description="No entries for this signal appeared in the returned results." compact />
        </section>

        <template v-if="usage && activeUsageSection === 'metrics'">
          <section ref="cardinalitySection" class="metric-section">
            <div class="report-intro">
              <h2>Cardinality explorer <span>· {{ totalSeries.toLocaleString() }} series</span></h2>
              <p>Top 100 gauge and sum metrics by series in the last hour. Select a metric to compare its labels.</p>
            </div>
            <DataTable v-if="cardinalityList.length" class="cardinality-table" bare>
              <thead><tr><th>Metric</th><th class="num">Labels</th><th class="num">Series</th></tr></thead>
              <tbody>
                <template v-for="row in cardinalityList" :key="row.metric_name">
                  <tr class="card-row" :class="{ expanded: expandedMetric === row.metric_name }" @click="toggleMetric(row.metric_name)">
                    <td>
                      <button :aria-expanded="expandedMetric === row.metric_name">
                        <span aria-hidden="true">{{ expandedMetric === row.metric_name ? '▾' : '▸' }}</span>
                        {{ row.metric_name }}
                      </button>
                    </td>
                    <td class="num">{{ row.label_count }}</td>
                    <td><div class="report-meter">
                      <span class="report-track" aria-hidden="true"><span :style="{ width: cardinalityPct(row.series_count) + '%' }"></span></span>
                      <span class="report-number">{{ row.series_count.toLocaleString() }}</span>
                    </div></td>
                  </tr>
                  <tr v-if="expandedMetric === row.metric_name" class="breakdown-row">
                    <td colspan="3">
                      <p v-if="loadingBreakdown" role="status">Loading labels…</p>
                      <p v-else-if="breakdownFailed" role="alert">Couldn’t load the labels. Reopen this metric to retry.</p>
                      <template v-else-if="labelBreakdown?.labels.length">
                        <strong>{{ labelBreakdown.total_series.toLocaleString() }} series</strong>
                        <p>Share of distinct values across the labels shown.</p>
                        <DataTable bare>
                          <thead><tr><th>Label</th><th class="num">Distinct values</th><th class="num">Share</th></tr></thead>
                          <tbody>
                            <tr v-for="label in labelBreakdown.labels" :key="label.label_key">
                              <td>{{ label.label_key }}</td><td class="num">{{ label.unique_values.toLocaleString() }}</td>
                              <td><div class="report-meter">
                                <span class="report-track" aria-hidden="true"><span :style="{ width: labelShare(label) + '%' }"></span></span>
                                <span class="report-number">{{ labelShare(label).toFixed(1) }}%</span>
                              </div></td>
                            </tr>
                          </tbody>
                        </DataTable>
                      </template>
                      <p v-else>No label data available.</p>
                    </td>
                  </tr>
                </template>
              </tbody>
            </DataTable>
            <p v-else class="report-note">No cardinality data available.</p>
          </section>
          <section ref="unusedSection" class="metric-section">
            <div class="report-intro">
              <h2>Unused metrics <span>· {{ unusedList.length }}</span></h2>
              <p>Up to 200 gauge and sum metrics collected in the last day with no recorded query in the last {{ daysBack }} days.</p>
            </div>
            <DataTable v-if="unusedList.length" bare>
              <thead><tr><th>Metric</th></tr></thead>
              <tbody><tr v-for="row in unusedList" :key="row.metric_name"><td class="signal-name">{{ row.metric_name }}</td></tr></tbody>
            </DataTable>
            <p v-else class="report-note">No unused metrics returned.</p>
          </section>
        </template>
      </template>
    </div>
  </div>
</template>

<style scoped src="../styles/views/TelemetryReport.css"></style>
<style scoped src="../styles/views/UsageView.css"></style>
