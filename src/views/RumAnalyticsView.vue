<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import DataTable from '../components/DataTable.vue'
import EmptyState from '../components/EmptyState.vue'
import RumAppLayout from '../components/RumAppLayout.vue'
import TimePicker from '../components/TimePicker.vue'
import { useApi } from '../composables/useApi'
import { useRumTimeRange } from '../composables/useRumTimeRange'
import { useTenant } from '../composables/useTenant'
import type { Filter, RumAnalyticsBatch, RumAnalyticsTotals, RumBreakdownDimension, RumBreakdownRow, RumPageBackendEndpoint, RumPageVitalRow } from '../types'
import { breakdownFilter, periodChange, pivotPageVitals, sameFilter } from '../lib/rumAnalytics'
import { formatDurationMs } from '../lib/rumTime'

const props = defineProps<{ appName: string }>()
const api = useApi()
const { activeTenant } = useTenant()
const { minutes, timeRange } = useRumTimeRange()

const numberFormat = new Intl.NumberFormat()
const percentFormat = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 })

const filters = ref<Filter[]>([])
const request = computed(() => ({
  app_name: props.appName,
  time_range: timeRange.value,
  filters: [{ field: 'AppName', op: '=', value: props.appName }, ...filters.value],
}))
// Refetch when the request body or tenant changes, not on unrelated reactivity.
const requestKey = computed(() => `${activeTenant.value}:${JSON.stringify(request.value)}`)

function addFilter(dimension: RumBreakdownDimension, value: string) {
  const filter = breakdownFilter(dimension, value)
  if (!filters.value.some(existing => sameFilter(existing, filter))) filters.value = [...filters.value, filter]
}

function removeFilter(index: number) {
  filters.value = filters.value.filter((_, i) => i !== index)
}

// ── Overview tiles ──

const tiles: Array<{ key: keyof RumAnalyticsTotals; label: string; kind: 'count' | 'rate' | 'duration'; higherIsBetter: boolean }> = [
  { key: 'visitors', label: 'Visitors', kind: 'count', higherIsBetter: true },
  { key: 'sessions', label: 'Sessions', kind: 'count', higherIsBetter: true },
  { key: 'page_views', label: 'Page views', kind: 'count', higherIsBetter: true },
  { key: 'bounce_rate', label: 'Bounce rate', kind: 'rate', higherIsBetter: false },
  { key: 'avg_session_duration_ms', label: 'Avg session', kind: 'duration', higherIsBetter: true },
]
const overview = ref<{ current: RumAnalyticsTotals; previous: RumAnalyticsTotals } | null>(null)
const overviewFailed = ref(false)
const changes = computed(() => Object.fromEntries(tiles.map(tile => [tile.key, overview.value
  ? periodChange(overview.value.current[tile.key], overview.value.previous[tile.key], tile.kind === 'rate' ? 'rate' : 'count', tile.higherIsBetter)
  : null])))

function tileValue(kind: string, value: number): string {
  if (kind === 'rate') return percentFormat.format(value)
  if (kind === 'duration') return formatDurationMs(value)
  return numberFormat.format(value)
}

// ── Breakdowns ──

const groups = [
  { title: 'Pages', dimensions: [['path', 'Paths'], ['entry_page', 'Entry'], ['exit_page', 'Exit']] },
  { title: 'Sources', dimensions: [['referrer_domain', 'Referrers'], ['utm_source', 'UTM source'], ['utm_medium', 'UTM medium'], ['utm_campaign', 'UTM campaign']] },
  { title: 'Technology', dimensions: [['browser', 'Browser'], ['os', 'OS'], ['device', 'Device']] },
  { title: 'Location', dimensions: [['country', 'Country'], ['language', 'Language']] },
] as Array<{ title: string; dimensions: Array<[RumBreakdownDimension, string]> }>
const selected = reactive<RumBreakdownDimension[]>(groups.map(group => group.dimensions[0]![0]))
const breakdowns = reactive<Record<number, { rows: RumBreakdownRow[]; loading: boolean; failed: boolean }>>(
  Object.fromEntries(groups.map((_, i) => [i, { rows: [], loading: false, failed: false }])),
)

// A full refresh shares one request. Single-control changes and older servers use individual reads.
type PendingBatch = Promise<RumAnalyticsBatch | undefined>
const BREAKDOWN_LIMIT = 10
const generations = groups.map(() => 0)

async function loadBreakdown(index: number, batch?: PendingBatch) {
  const generation = ++generations[index]!
  const state = breakdowns[index]!
  state.loading = true
  state.failed = false
  try {
    const data = await batch
    if (generation !== generations[index]) return
    const dimension = selected[index]!
    const rows = data === undefined
      ? (await api.rumBreakdown({ ...request.value, dimension, limit: BREAKDOWN_LIMIT })).rows
      : data.breakdowns?.[dimension]
    if (generation !== generations[index]) return
    state.rows = rows ?? []
    state.failed = !rows
  } catch {
    if (generation === generations[index]) state.failed = true
  } finally {
    if (generation === generations[index]) state.loading = false
  }
}

// ── Per-page vitals and backend endpoints ──

const VITALS = ['LCP', 'INP', 'CLS', 'FCP', 'TTFB']
const PERCENTILES = [75, 90, 99] as const
const percentile = ref<75 | 90 | 99>(75)
const pageVitals = ref<ReturnType<typeof pivotPageVitals>>([])
const vitalsFailed = ref(false)
const selectedPage = ref('')
const endpoints = ref<RumPageBackendEndpoint[]>([])
const endpointsLoading = ref(false)
const endpointsFailed = ref(false)

function vitalText(name: string, value: number | undefined): string {
  if (value == null) return '—'
  return name === 'CLS' ? value.toFixed(3) : formatDurationMs(value)
}

// A new window can drop the selected page. Wait for vitals to confirm its replacement.
const backendWindow = computed(() => JSON.stringify([activeTenant.value, props.appName, timeRange.value]))
const vitalsWindow = ref('')
let vitalsGeneration = 0

async function loadVitals(batch?: PendingBatch) {
  const generation = ++vitalsGeneration
  vitalsFailed.value = false
  let rows: RumPageVitalRow[] | null
  try {
    const data = await batch
    if (generation !== vitalsGeneration) return
    rows = data === undefined
      ? (await api.rumPageVitals({ ...request.value, percentile: percentile.value })).vitals
      : data.vitals
  } catch {
    rows = null
  }
  if (generation !== vitalsGeneration) return
  vitalsFailed.value = !rows
  pageVitals.value = pivotPageVitals(rows ?? [])
  if (!pageVitals.value.some(row => row.page === selectedPage.value)) selectedPage.value = pageVitals.value[0]?.page ?? ''
  if (rows) vitalsWindow.value = backendWindow.value
}

let supportsBatch = true

async function loadBatch(signal: AbortSignal): PendingBatch {
  if (!supportsBatch) return
  try {
    return await api.rumAnalyticsBatch({
      ...request.value, dimensions: [...selected], breakdown_limit: BREAKDOWN_LIMIT, percentile: percentile.value,
    }, signal)
  } catch (error) {
    const status = (error as { status?: number } | null)?.status
    // Only a missing route warrants retrying the six individual reads.
    if (signal.aborted || (status !== 404 && status !== 405)) throw error
    supportsBatch = false
  }
}

watch(requestKey, async (_, _old, onCleanup) => {
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  const batch = loadBatch(controller.signal)
  overviewFailed.value = false
  groups.forEach((_, index) => loadBreakdown(index, batch))
  void loadVitals(batch)
  try {
    const data = await batch
    if (controller.signal.aborted) return
    const result = data === undefined ? await api.rumAnalyticsOverview(request.value) : data.overview
    if (controller.signal.aborted) return
    overview.value = result?.current && result.previous ? result : null
    overviewFailed.value = !overview.value
  } catch {
    if (controller.signal.aborted) return
    overview.value = null
    overviewFailed.value = true
  }
}, { immediate: true })

// Changing a single control only replaces that panel, even if a batch is still pending.
watch(() => [...selected], (now, before) => {
  now.forEach((dimension, index) => {
    if (dimension !== before[index]) void loadBreakdown(index)
  })
})
watch(percentile, () => { void loadVitals() })

watch([selectedPage, backendWindow, vitalsWindow], async ([page, requested, confirmed], _old, onCleanup) => {
  let current = true
  onCleanup(() => { current = false })
  endpoints.value = []
  endpointsFailed.value = false
  endpointsLoading.value = !!page && requested === confirmed
  if (!endpointsLoading.value) return
  try {
    const res = await api.rumPageBackend({ app_name: props.appName, page_path: page, time_range: timeRange.value })
    if (current) endpoints.value = res.endpoints ?? []
  } catch {
    if (current) endpointsFailed.value = true
  } finally {
    if (current) endpointsLoading.value = false
  }
}, { immediate: true })
</script>

<template>
  <RumAppLayout :app-name="appName">
    <template #controls>
      <TimePicker v-model="minutes" />
    </template>

    <section class="rum-section" aria-labelledby="rum-analytics-title">
      <header class="rum-section-head">
        <div>
          <h2 id="rum-analytics-title">Analytics</h2>
          <p>Traffic, sources and page speed. Click any value in a table to filter the whole tab.</p>
        </div>
      </header>

      <div v-if="filters.length" class="rum-chips" aria-label="Active filters">
        <button v-for="(filter, index) in filters" :key="index" type="button" class="rum-chip" :aria-label="`Remove filter ${filter.field} ${filter.op} ${filter.value}`" @click="removeFilter(index)">
          <span class="rum-mono">{{ filter.field }} {{ filter.op === 'LIKE' ? 'contains' : '=' }} {{ String(filter.value).replace(/^%|%$/g, '') || '(empty)' }}</span>
          <span aria-hidden="true">×</span>
        </button>
        <button type="button" class="rum-btn" @click="filters = []">Clear filters</button>
      </div>

      <div class="rum-tiles" aria-live="polite">
        <div v-for="tile in tiles" :key="tile.key" class="rum-tile">
          <span class="rum-tile-label">{{ tile.label }}</span>
          <span class="rum-tile-value">{{ overview ? tileValue(tile.kind, overview.current[tile.key]) : '—' }}</span>
          <span
            v-if="overview"
            class="rum-delta"
            :class="changes[tile.key] ? (changes[tile.key]!.good ? 'rum-delta-good' : 'rum-delta-bad') : 'rum-muted'"
          >{{ changes[tile.key] ? `${changes[tile.key]!.label} vs previous period` : 'No previous data' }}</span>
        </div>
      </div>
      <p v-if="overviewFailed" class="rum-note rum-error-text" role="alert">Could not load the traffic overview.</p>

      <div class="rum-grid-2">
        <div v-for="(group, index) in groups" :key="group.title" class="rum-panel">
          <div class="rum-panel-head">
            <h3 class="rum-panel-title">{{ group.title }}</h3>
            <div class="rum-segmented" role="group" :aria-label="`${group.title} breakdown`">
              <button v-for="[dimension, label] in group.dimensions" :key="dimension" type="button" :aria-pressed="selected[index] === dimension" @click="selected[index] = dimension">{{ label }}</button>
            </div>
          </div>
          <EmptyState v-if="breakdowns[index]!.failed" title="Could not load this breakdown" tone="error" compact />
          <DataTable v-else class="rum-list" bare>
            <thead>
              <tr>
                <th scope="col">{{ group.dimensions.find(([d]) => d === selected[index])?.[1] }}</th>
                <th scope="col" class="rum-num">Visitors</th>
                <th scope="col" class="rum-num">Sessions</th>
                <th scope="col" class="rum-num">Views</th>
                <th scope="col" class="rum-num">Bounce</th>
              </tr>
            </thead>
            <tbody :aria-busy="breakdowns[index]!.loading">
              <tr v-for="row in breakdowns[index]!.rows" :key="row.value">
                <td class="rum-ellipsis">
                  <button type="button" class="rum-value-button rum-mono" :title="`Filter by ${row.value || '(empty)'}`" @click="addFilter(selected[index]!, row.value)">{{ row.value || '(none)' }}</button>
                </td>
                <td class="rum-num">{{ numberFormat.format(row.visitors) }}</td>
                <td class="rum-num">{{ numberFormat.format(row.sessions) }}</td>
                <td class="rum-num">{{ numberFormat.format(row.page_views) }}</td>
                <td class="rum-num">{{ percentFormat.format(row.bounce_rate) }}</td>
              </tr>
            </tbody>
          </DataTable>
          <EmptyState v-if="!breakdowns[index]!.failed && !breakdowns[index]!.loading && !breakdowns[index]!.rows.length" title="No data for this breakdown" compact />
        </div>
      </div>

      <div class="rum-grid-2">
        <div class="rum-panel">
          <div class="rum-panel-head">
            <div>
              <h3 class="rum-panel-title">Page speed</h3>
              <p class="rum-panel-sub">Web vitals per page. Select a page to see the backend calls behind it.</p>
            </div>
            <div class="rum-segmented" role="group" aria-label="Percentile">
              <button v-for="p in PERCENTILES" :key="p" type="button" :aria-pressed="percentile === p" @click="percentile = p">p{{ p }}</button>
            </div>
          </div>
          <EmptyState v-if="vitalsFailed" title="Could not load page vitals" tone="error" compact />
          <DataTable v-else class="rum-list" bare>
            <thead>
              <tr>
                <th scope="col">Page</th>
                <th v-for="vital in VITALS" :key="vital" scope="col" class="rum-num">{{ vital }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in pageVitals" :key="row.page" :class="{ 'rum-selected': row.page === selectedPage }">
                <td class="rum-ellipsis">
                  <button type="button" class="rum-value-button rum-mono" :aria-pressed="row.page === selectedPage" @click="selectedPage = row.page">{{ row.page || '(none)' }}</button>
                </td>
                <td v-for="vital in VITALS" :key="vital" class="rum-num">{{ vitalText(vital, row.vitals[vital]) }}</td>
              </tr>
            </tbody>
          </DataTable>
          <EmptyState v-if="!vitalsFailed && !pageVitals.length" title="No web vitals in this period" compact />
        </div>

        <div class="rum-panel">
          <div class="rum-panel-head">
            <div>
              <h3 class="rum-panel-title">Backend endpoints</h3>
              <p class="rum-panel-sub">
                <template v-if="selectedPage">Server spans traced from <span class="rum-mono">{{ selectedPage }}</span>.</template>
                <template v-else>Select a page.</template>
              </p>
            </div>
          </div>
          <EmptyState v-if="endpointsFailed" title="Could not load backend endpoints" tone="error" compact />
          <DataTable v-else class="rum-list" bare>
            <thead>
              <tr>
                <th scope="col">Service</th>
                <th scope="col">Endpoint</th>
                <th scope="col" class="rum-num">Calls</th>
                <th scope="col" class="rum-num">p75</th>
                <th scope="col" class="rum-num">Errors</th>
              </tr>
            </thead>
            <tbody :aria-busy="endpointsLoading">
              <tr v-for="endpoint in endpoints" :key="endpoint.service + endpoint.name">
                <td><RouterLink :to="{ name: 'service-detail', params: { serviceName: endpoint.service } }">{{ endpoint.service }}</RouterLink></td>
                <td class="rum-mono rum-ellipsis" :title="endpoint.name">{{ endpoint.name }}</td>
                <td class="rum-num">{{ numberFormat.format(endpoint.count) }}</td>
                <td class="rum-num">{{ formatDurationMs(endpoint.p75_ms) }}</td>
                <td class="rum-num" :class="{ 'rum-error-text': endpoint.error_rate > 0 }">{{ percentFormat.format(endpoint.error_rate) }}</td>
              </tr>
            </tbody>
          </DataTable>
          <EmptyState
            v-if="selectedPage && backendWindow === vitalsWindow && !endpointsFailed && !endpointsLoading && !endpoints.length"
            title="No traced backend calls from this page"
            description="Set propagateTraces.origins in the SDK so fetch and XHR calls carry trace context to your backend."
            compact
          />
        </div>
      </div>
    </section>
  </RumAppLayout>
</template>

<style src="../styles/views/RumPages.css"></style>
