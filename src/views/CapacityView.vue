<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef } from 'vue'
import { useApi } from '../composables/useApi'
import { usePollingTask } from '../composables/usePollingTask'
import ReportRefresh from '../components/ReportRefresh.vue'
import EmptyState from '../components/EmptyState.vue'
import DataTable from '../components/DataTable.vue'
import {
  appendCapacitySnapshot,
  capacityGuideRows,
  REQUIRED_SUSTAINED_SAMPLES,
  evaluateCapacity,
  type CapacitySnapshot,
} from '../lib/capacityModel'

const api = useApi()
const metrics = shallowRef(new Map<string, number>())
const storageBytes = ref(0)
const storageRows = ref(0)
const ingestBuffer = ref<{ pending_bytes: number; used_pct: number; oldest_age_secs: number } | null>(null)
const capacityHistory = ref<CapacitySnapshot[]>([])
const loading = ref(false)
const error = ref('')
const refreshedAt = ref<Date | null>(null)

function parseMetrics(text: string): Map<string, number> {
  const values = new Map<string, number>()
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('#')) continue
    const match = line.match(/^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{[^}]*\})?\s+([-+0-9.eEInfNa]+)$/)
    if (!match) continue
    const name = match[1]
    const sample = match[2]
    if (!name || sample === undefined) continue
    const value = Number(sample)
    if (!Number.isFinite(value)) continue
    // Keep per-probe health separate. Summing other engines' timestamps hides stale data.
    if (name === 'rush_engine_last_run_timestamp' || name === 'rush_ch_health_probe_valid') {
      values.set(line.split(/\s/, 1)[0]!, value)
    } else {
      values.set(name, (values.get(name) || 0) + value)
    }
  }
  return values
}

function metric(name: string): number { return metrics.value.get(name) || 0 }
function optionalMetric(name: string): number | null { return metrics.value.get(name) ?? null }
function positiveMetric(name: string): number | null {
  const value = optionalMetric(name)
  return value !== null && value > 0 ? value : null
}
function ratio(value: number | null, limit: number | null): number | null {
  return value !== null && limit !== null && limit > 0 ? value / limit : null
}

const diskFree = computed(() => optionalMetric('rush_stats_disk_local_free_bytes'))
const diskTotal = computed(() => metric('rush_stats_disk_local_total_bytes'))
const diskUsedPct = computed<number | null>(() => optionalMetric('rush_ch_max_disk_used_pct')
  ?? (diskTotal.value > 0 && diskFree.value !== null ? ((diskTotal.value - diskFree.value) / diskTotal.value) * 100 : null))
const processMemory = computed(() => optionalMetric('rush_process_resident_memory_bytes'))
const processMemoryLimit = computed(() => positiveMetric('rush_process_memory_limit_bytes'))
const processMemoryRatio = computed(() => ratio(processMemory.value, processMemoryLimit.value))
const processCpuRatio = computed(() => optionalMetric('rush_process_cpu_utilization_ratio'))
const processOpenFds = computed(() => optionalMetric('rush_process_open_fds'))
const processOpenFdsLimit = computed(() => positiveMetric('rush_process_open_fds_limit'))
const chMemory = computed(() => {
  const tracked = optionalMetric('rush_ch_memory_tracking_bytes')
  const resident = optionalMetric('rush_ch_memory_resident_bytes')
  return tracked === null && resident === null ? null : Math.max(tracked ?? 0, resident ?? 0)
})
const chMemoryLimit = computed(() => positiveMetric('rush_ch_memory_capacity_bytes'))
const chMemoryRatio = computed(() => ratio(chMemory.value, chMemoryLimit.value))
const recentQueries = computed(() => optionalMetric('rush_ch_query_log_recent_queries'))
const queryP95 = computed<number | null>(() => (recentQueries.value ?? 0) > 0
  ? optionalMetric('rush_ch_query_log_p95_duration_ms')
  : null)
const activeQueries = computed(() => optionalMetric('rush_ch_active_queries'))
const queryLimit = computed(() => positiveMetric('rush_ch_max_concurrent_select_queries'))
const queryConcurrencyRatio = computed(() => ratio(activeQueries.value, queryLimit.value))
const longestQueryMs = computed(() => {
  const seconds = optionalMetric('rush_ch_longest_running_query_secs')
  return seconds !== null && seconds > 0 ? seconds * 1_000 : null
})
const activeMerges = computed(() => optionalMetric('rush_ch_active_merges'))
const activeMutations = computed(() => optionalMetric('rush_ch_active_mutations'))
const oldestMutationSecs = computed(() => optionalMetric('rush_ch_oldest_mutation_secs'))
const backgroundPoolSize = computed(() => positiveMetric('rush_ch_background_pool_size'))
const backgroundPoolRatio = computed(() => ratio(optionalMetric('rush_ch_background_pool_task'), backgroundPoolSize.value))
const maxParts = computed(() => metric('rush_ch_max_part_count_for_partition'))
const partsDelayThreshold = computed(() => positiveMetric('rush_ch_parts_delay_threshold'))
const spoolPct = computed(() => ingestBuffer.value?.used_pct ?? 0)

function recordCapacitySnapshot() {
  capacityHistory.value = appendCapacitySnapshot(capacityHistory.value, {
    capturedAt: Date.now(),
    queryP95Ms: queryP95.value,
    activeQueries: activeQueries.value,
    queryLimit: queryLimit.value,
    spoolUsedPct: spoolPct.value,
    spoolOldestAgeSecs: ingestBuffer.value?.oldest_age_secs || 0,
    diskUsedPct: diskUsedPct.value,
    maxParts: maxParts.value,
    partsDelayThreshold: partsDelayThreshold.value,
    delayedInserts: metric('rush_ch_delayed_inserts'),
    rejectedInsertsTotal: metric('rush_ch_rejected_inserts_total'),
    backgroundPoolTasks: metric('rush_ch_background_pool_task'),
    backgroundPoolSize: positiveMetric('rush_ch_background_pool_size'),
    oldestMutationSecs: metric('rush_ch_oldest_mutation_secs'),
    mutationPartsToDo: metric('rush_ch_mutation_parts_to_do'),
    failedMutations: metric('rush_ch_failed_mutations'),
    clickhouseMemoryBytes: chMemory.value ?? 0,
    clickhouseMemoryLimitBytes: chMemoryLimit.value,
    apiMemoryBytes: processMemory.value ?? 0,
    apiMemoryLimitBytes: processMemoryLimit.value,
    apiCpuUtilizationRatio: processCpuRatio.value,
    openFds: processOpenFds.value,
    openFdsLimit: processOpenFdsLimit.value,
  })
}

async function load() {
  await loadCapacity(false)
}

async function loadCapacity(rethrow: boolean, signal?: AbortSignal) {
  loading.value = true
  try {
    const samples = parseMetrics(await api.getSystemMetrics(signal))
    // Allow two missed 15-second stats ticks. Older servers may lack some gauges.
    const age = Date.now() / 1000 - (samples.get('rush_engine_last_run_timestamp{engine="stats_engine"}') ?? 0)
    const fresh = age >= -5 && age <= 45
    const storageValid = samples.get('rush_ch_health_probe_valid{probe="storage_bytes"}') === 1
      && samples.get('rush_ch_health_probe_valid{probe="storage_rows"}') === 1
    const bytes = samples.get('rush_stats_storage_bytes')
    const rows = samples.get('rush_stats_storage_rows')
    const pending = samples.get('rush_ingest_spool_bytes')
    const ratio = samples.get('rush_ingest_spool_utilization_ratio')
    const oldest = samples.get('rush_ingest_spool_oldest_age_secs')
    const [storage, buffer] = await Promise.all([
      fresh && storageValid && bytes != null && rows != null
        ? { bytes, rows }
        : api.getStats({}, signal).then(({ storage }) => ({
            bytes: storage.reduce((sum, table) => sum + table.bytes_on_disk, 0),
            rows: storage.reduce((sum, table) => sum + table.total_rows, 0),
          })),
      fresh && pending != null && ratio != null && oldest != null
        ? { pending_bytes: pending, used_pct: ratio * 100, oldest_age_secs: oldest }
        : api.getIngestBuffer(signal),
    ])
    if (signal?.aborted) return
    error.value = ''
    metrics.value = samples
    storageBytes.value = storage.bytes
    storageRows.value = storage.rows
    ingestBuffer.value = buffer
    refreshedAt.value = new Date()
    recordCapacitySnapshot()
  } catch (e: any) {
    if (signal?.aborted) return
    error.value = e?.message || 'Unable to load capacity telemetry.'
    if (rethrow) throw e
  } finally {
    loading.value = false
  }
}

const refreshLoop = usePollingTask({ category: 'capacity', intervalMs: 15_000, run: ({ signal }) => loadCapacity(true, signal) })

onMounted(() => {
  load()
  refreshLoop.start()
})
onUnmounted(() => refreshLoop.stop())

function formatBytes(bytes: number | null): string {
  if (bytes == null) return '—'
  if (bytes >= 1099511627776) return `${(bytes / 1099511627776).toFixed(2)} TiB`
  if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(2)} GiB`
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MiB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${Math.round(bytes)} B`
}
function formatCount(value: number | null): string {
  if (value === null) return '—'
  if (value >= 1e9) return `${(value / 1e9).toFixed(1)}B`
  if (value >= 1e6) return `${(value / 1e6).toFixed(1)}M`
  if (value >= 1e3) return `${(value / 1e3).toFixed(1)}K`
  return Math.round(value).toLocaleString()
}
function formatDuration(ms: number | null): string {
  if (ms === null) return '—'
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`
}
function formatPercent(value: number | null): string {
  return value === null ? '—' : `${(value * 100).toFixed(1)}%`
}
const guide = ref(false)
const recommendations = computed(() => evaluateCapacity(capacityHistory.value).sort((a, b) => {
  const order = { urgent: 0, watch: 1, stable: 2 }
  return order[a.severity] - order[b.severity]
}))
const buildingBaseline = computed(() => capacityHistory.value.length < REQUIRED_SUSTAINED_SAMPLES)
const resourceRows = computed(() => {
  const tasks = optionalMetric('rush_ch_background_pool_task')
  const parts = optionalMetric('rush_ch_max_part_count_for_partition')
  const mutationAge = oldestMutationSecs.value ? Math.ceil(oldestMutationSecs.value / 60) + 'm' : '—'
  return [
    {
      name: 'Active queries', utilization: queryConcurrencyRatio.value, used: formatCount(activeQueries.value), limit: formatCount(queryLimit.value),
      context: `Longest running ${formatDuration(longestQueryMs.value)}`,
    },
    {
      name: 'Ingest buffer', utilization: spoolPct.value / 100, used: formatBytes(ingestBuffer.value?.pending_bytes ?? null), limit: null,
      context: `Oldest ${formatDuration((ingestBuffer.value?.oldest_age_secs ?? 0) * 1000)} · delayed inserts ${formatCount(optionalMetric('rush_ch_delayed_inserts'))}`,
    },
    {
      name: 'Fullest disk', utilization: diskUsedPct.value === null ? null : diskUsedPct.value / 100,
      used: null, limit: null, context: `${formatBytes(storageBytes.value)} stored across ${formatCount(storageRows.value)} rows`,
    },
    {
      name: 'ClickHouse memory', utilization: chMemoryRatio.value, used: formatBytes(chMemory.value), limit: formatBytes(chMemoryLimit.value),
      context: 'Higher of tracked and resident memory',
    },
    {
      name: 'Background pool', utilization: backgroundPoolRatio.value, used: formatCount(tasks), limit: formatCount(backgroundPoolSize.value),
      context: `${formatCount(activeMerges.value)} merges · ${formatCount(activeMutations.value)} mutations` + (oldestMutationSecs.value ? ` · oldest ${mutationAge}` : ''),
    },
    {
      name: 'Parts per partition', utilization: ratio(parts, partsDelayThreshold.value), used: formatCount(parts), limit: formatCount(partsDelayThreshold.value),
      context: 'Peak count against the insert delay threshold',
    },
    {
      name: 'API memory', utilization: processMemoryRatio.value, used: formatBytes(processMemory.value), limit: formatBytes(processMemoryLimit.value),
      context: 'Resident memory',
    },
    {
      name: 'API CPU', utilization: processCpuRatio.value, used: null, limit: null,
      context: `${formatCount(optionalMetric('rush_runtime_alive_tasks'))} active runtime tasks`,
    },
    {
      name: 'Open files', utilization: ratio(processOpenFds.value, processOpenFdsLimit.value), used: formatCount(processOpenFds.value), limit: formatCount(processOpenFdsLimit.value),
      context: 'API file descriptors',
    },
  ]
})
const missingLimits = computed(() => resourceRows.value.filter(r => r.utilization === null).length)
</script>

<template>
  <div class="capacity-page report-page">
    <header class="report-header">
      <h1>Capacity</h1>
      <div class="report-controls">
        <span class="capacity-live" v-if="refreshedAt && !error">Refreshes every 15s</span>
        <ReportRefresh class="capacity-refresh" :disabled="loading" @click="load" />
      </div>
      <p class="report-summary">System-wide resource usage<span v-if="refreshedAt" class="report-time">Last updated {{ refreshedAt.toLocaleTimeString() }}</span></p>
    </header>
    <EmptyState v-if="error" tone="error" icon="!" :title="refreshedAt ? 'Refresh failed. Showing the last reading.' : 'Capacity data unavailable'" :description="error" compact>
      <template #action><button class="report-button" :disabled="loading" @click="load">Retry</button></template>
    </EmptyState>
    <EmptyState v-else-if="!refreshedAt" title="Reading capacity signals…" tone="loading" compact />
    <div v-if="refreshedAt" class="report-panel">
      <div class="report-bar">
        <nav class="report-tabs" aria-label="Capacity sections">
          <button :aria-current="!guide ? 'page' : undefined" @click="guide = false">Overview</button>
          <button :aria-current="guide ? 'page' : undefined" @click="guide = true">Thresholds</button>
        </nav>
        <RouterLink class="report-link" :to="{ name: 'usage' }">Usage <span aria-hidden="true">→</span></RouterLink>
      </div>
      <template v-if="!guide">
        <section class="capacity-actions" aria-label="Capacity guidance">
          <article v-for="item in recommendations" :key="item.title" :class="item.severity">
            <div>
              <h2>{{ item.title }}</h2>
              <p v-if="item.severity !== 'stable'">{{ item.body }}</p>
              <p v-if="item.severity !== 'stable'" class="capacity-evidence">{{ item.evidence }}</p>
              <p v-else-if="buildingBaseline">Read pressure needs {{ REQUIRED_SUSTAINED_SAMPLES }} spaced readings. Disk and ingest checks are already active.</p>
              <p v-else>Available readings are below the alert thresholds.</p>
            </div>
            <div v-if="item.severity !== 'stable'" class="capacity-response">
              <strong>{{ item.severity === 'urgent' ? 'Act now' : 'Watch' }}</strong>
              <p>{{ item.action }}</p>
            </div>
            <span v-else-if="buildingBaseline" class="report-number">{{ capacityHistory.length }} / {{ REQUIRED_SUSTAINED_SAMPLES }} readings</span>
          </article>
        </section>
        <section class="capacity-queries" aria-label="Query performance">
          <div><strong>Read performance</strong><p>SELECTs excluding probes · last 5m</p></div>
          <div><span>Queries</span><strong>{{ formatCount(recentQueries) }}</strong></div>
          <div><span>p95 latency</span><strong>{{ formatDuration(queryP95) }}</strong></div>
          <div><span>Query errors</span><strong>{{ formatCount(optionalMetric('rush_ch_query_log_recent_errors')) }}</strong></div>
        </section>
        <DataTable class="capacity-table" bare>
          <thead><tr><th>Resource</th><th>Utilization</th><th>Used / limit</th><th>Details</th></tr></thead>
          <tbody>
            <tr v-for="row in resourceRows" :key="row.name">
              <td><strong>{{ row.name }}</strong></td>
              <td>
                <div v-if="row.utilization !== null" class="report-meter">
                  <span class="report-track" aria-hidden="true"><span :style="{ width: Math.min(100, Math.max(0, row.utilization * 100)) + '%' }"></span></span>
                  <span class="report-number">{{ formatPercent(row.utilization) }}</span>
                </div>
                <span v-else class="capacity-unknown">Unavailable</span>
              </td>
              <td class="capacity-limit" :class="{ empty: !row.used }">
                <template v-if="row.used">{{ row.used }}<span v-if="row.limit"> / {{ row.limit }}</span></template>
                <span v-else>—</span>
              </td>
              <td>{{ row.context }}</td>
            </tr>
          </tbody>
        </DataTable>
        <p v-if="missingLimits" class="report-note">Utilization needs both a reading and a known limit. A dash indicates unavailable data or a resource reported only as a percentage.</p>
      </template>
      <template v-else>
        <div class="report-intro">
          <h2>When to scale</h2>
          <p>Read pressure must persist for three samples. Disk pressure, ingest failures and exhausted memory can trigger immediate action.</p>
        </div>
        <DataTable bare class="capacity-guide">
          <thead><tr><th>Signal</th><th>Watch / urgent</th><th>Recommended response</th></tr></thead>
          <tbody>
            <tr v-for="row in capacityGuideRows" :key="row.signal"><td><strong>{{ row.signal }}</strong></td><td>{{ row.threshold }}</td><td>{{ row.move }}</td></tr>
          </tbody>
        </DataTable>
      </template>
    </div>
  </div>
</template>

<style scoped src="../styles/views/TelemetryReport.css"></style>
<style scoped src="../styles/views/CapacityView.css"></style>
