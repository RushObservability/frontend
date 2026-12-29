<script setup lang="ts">
import { ref, onMounted, computed, watch, onUnmounted, defineAsyncComponent } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { useApi } from '../composables/useApi'
import { useAuth } from '../composables/useAuth'
import { useTenant } from '../composables/useTenant'
import { GRAPH_REFRESH_MS, selectCatalogService } from '../composables/serviceCatalog'
import { usePollingTask } from '../composables/usePollingTask'
import { useTimeRangePreference } from '../composables/useTimeRangePreference'
import type { ServiceEntry, GraphNode, GraphEdge, Funnel, FunnelStep } from '../types'
import TimePicker from '../components/TimePicker.vue'
import DataTable, { type DataTableColumn } from '../components/DataTable.vue'
import EmptyState from '../components/EmptyState.vue'
import DeleteConfirmationModal from '../components/DeleteConfirmationModal.vue'

const TraceFunnelReport = defineAsyncComponent(() => import('../components/TraceFunnelReport.vue'))
const ServiceMap = defineAsyncComponent(() => import('../components/ServiceMap.vue'))

const router = useRouter()
const route  = useRoute()
const api = useApi()
const { canWrite } = useAuth()
// The Services page is built entirely from APM (trace/span) data, so it can't
// function when APM is disabled for the active tenant. Load the tenant list (if
// needed) so we know whether to show the "needs APM" notice instead.
const { apmEnabled, loadTenants: loadTenantSignals, loaded: tenantsLoaded } = useTenant()
if (!tenantsLoaded.value) loadTenantSignals()
const serviceNames = ref<string[]>([])
const services = ref<ServiceEntry[]>([])
const searchFilter = ref('')
const viewMode = ref<'catalog' | 'graph' | 'funnels'>(
  (route.query.view as string) === 'funnels' ? 'funnels'
  : (route.query.view as string) === 'graph'   ? 'graph'
  : 'catalog'
)

// Graph state
const graphNodes = ref<GraphNode[]>([])
const graphEdges = ref<GraphEdge[]>([])
const graphMinutes = useTimeRangePreference()
const graphLoading = ref(false)
const graphError = ref(false)
const graphSnapshotMinutes = ref(graphMinutes.value)

// Catalog state
const catalogMinutes = graphMinutes
const namesLoaded = ref(false)

function onFvKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && showFunnelForm.value) { showFunnelForm.value = false }
}

onMounted(() => {
  window.addEventListener('keydown', onFvKey)
  if (viewMode.value === 'funnels') loadFunnels()
  else {
    loadServiceNames()
    loadGraphData()
  }
  if (viewMode.value === 'graph') graphLoop.start()
})

let loadingNames = false
async function loadServiceNames() {
  if (namesLoaded.value || loadingNames) return
  loadingNames = true
  // Fast call — just distinct service names, renders table immediately
  try {
    const names = await api.suggestValues('service_name')
    serviceNames.value = names.filter(Boolean).sort()
    namesLoaded.value = true
  } catch {
    // fallback to full service list
    try {
      const result = await api.getServices()
      services.value = result.services
      namesLoaded.value = true
    } catch { /* ignore */ }
  }
  loadingNames = false
}

// Whether we've loaded stats at least once
const statsLoaded = computed(() => graphNodes.value.length > 0)

// Catalog table rows — renders service names immediately, stats fill in when ready
interface CatalogRow extends Record<string, unknown> {
  service_name: string
  request_count: number
  error_count: number
  error_rate: number
  avg_duration_ms: number
  p50_ms: number
  p95_ms: number
  p99_ms: number
  health: string
}
const catalogRows = computed<CatalogRow[]>(() => {
  const nodeMap = new Map<string, GraphNode>()
  for (const n of graphNodes.value) nodeMap.set(n.service_name, n)

  const nameSet = new Set<string>()
  for (const name of serviceNames.value) nameSet.add(name)
  for (const s of services.value) nameSet.add(s.service_name)
  for (const n of graphNodes.value) nameSet.add(n.service_name)

  const names = [...nameSet].sort()
  const filtered = names.filter(
    (name) =>
      !searchFilter.value ||
      name.toLowerCase().includes(searchFilter.value.toLowerCase())
  )

  return filtered.map((name) => {
    const node = nodeMap.get(name)
    const errorRate = node && node.request_count > 0 ? node.error_count / node.request_count : 0
    return {
      service_name: name,
      request_count: node?.request_count ?? 0,
      error_count: node?.error_count ?? 0,
      error_rate: errorRate,
      avg_duration_ms: node?.avg_duration_ms ?? 0,
      p50_ms: node?.p50_ms ?? 0,
      p95_ms: node?.p95_ms ?? 0,
      p99_ms: node?.p99_ms ?? 0,
      health: errorRate > 0.1 ? 'unhealthy' : errorRate > 0.01 ? 'degraded' : 'healthy',
    }
  })
})

// ── Catalog table sorting ──
type CatSortKey = 'service_name' | 'request_count' | 'error_count' | 'error_rate' | 'p50_ms' | 'p95_ms' | 'p99_ms'
const catSortKey = ref<CatSortKey>('request_count')
const catSortDir = ref<'asc' | 'desc'>('desc')
const catalogColumns: DataTableColumn[] = [
  { key: 'service_name', label: 'Service Name', sortable: true, headerClass: 'col-name', cellClass: 'col-name' },
  { key: 'health', label: 'Health', cellClass: 'col-health' },
  { key: 'request_count', label: 'Requests', align: 'right', sortable: true, cellClass: 'col-num' },
  { key: 'error_count', label: 'Errors', align: 'right', sortable: true, cellClass: 'col-num' },
  { key: 'error_rate', label: 'Error %', align: 'right', sortable: true, cellClass: 'col-num' },
  { key: 'p50_ms', label: 'P50', align: 'right', sortable: true, cellClass: 'col-num' },
  { key: 'p95_ms', label: 'P95', align: 'right', sortable: true, cellClass: 'col-num' },
  { key: 'p99_ms', label: 'P99', align: 'right', sortable: true, cellClass: 'col-num' },
]
const sortedCatalogRows = computed(() => {
  const rows = [...catalogRows.value]
  const k = catSortKey.value
  const dir = catSortDir.value === 'asc' ? 1 : -1
  rows.sort((a, b) => {
    const av = a[k]
    const bv = b[k]
    if (typeof av === 'string') return dir * av.localeCompare(bv as string)
    return dir * ((av as number) - (bv as number))
  })
  return rows
})
function setCatSort(k: CatSortKey) {
  if (catSortKey.value === k) {
    catSortDir.value = catSortDir.value === 'asc' ? 'desc' : 'asc'
  } else {
    catSortKey.value = k
    catSortDir.value = k === 'service_name' ? 'asc' : 'desc'
  }
}
function onCatalogSort(key: string) {
  if (key === 'service_name' || key === 'request_count' || key === 'error_count' || key === 'error_rate' || key === 'p50_ms' || key === 'p95_ms' || key === 'p99_ms') {
    setCatSort(key)
  }
}
function openService(row: Record<string, unknown>) {
  const name = String(row.service_name ?? '')
  if (!name) return
  // Graph-only nodes still need the detail page's exact service lookup.
  if (graphUpdatedAt && (serviceNames.value.includes(name) || services.value.some(s => s.service_name === name))) {
    selectCatalogService(name, catalogMinutes.value, graphUpdatedAt, { nodes: graphNodes.value, edges: graphEdges.value })
  }
  router.push({ path: `/services/${encodeURIComponent(name)}`, query: { t: String(catalogMinutes.value) } })
}

function rowNumber(value: unknown): number {
  return typeof value === 'number' && isFinite(value) ? value : Number(value) || 0
}

function rowHealth(value: unknown): string {
  return typeof value === 'string' ? value : 'healthy'
}

function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return n.toString()
}

function formatMs(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`
  if (ms >= 1) return `${ms.toFixed(1)}ms`
  if (ms > 0) return `${(ms * 1000).toFixed(0)}us`
  return '-'
}

function formatPercent(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`
}

function latencyClass(ms: number): string {
  if (ms >= 1000) return 'lat-high'
  if (ms >= 200) return 'lat-med'
  return 'lat-ok'
}

// ── Graph logic ──

let graphUpdatedAt = 0
let graphRequest: { minutes: number; signal?: AbortSignal } | undefined

async function loadGraphData(signal?: AbortSignal) {
  const minutes = graphMinutes.value
  if (graphRequest?.minutes === minutes && !graphRequest.signal?.aborted) return
  const request = { minutes, signal }
  graphRequest = request
  graphLoading.value = true
  try {
    const result = await api.serviceGraph(minutes, signal)
    if (graphRequest !== request || signal?.aborted || minutes !== graphMinutes.value) return
    if (!Array.isArray(result.nodes) || !Array.isArray(result.edges)) throw new Error('Invalid service graph')
    graphError.value = false
    // The API caps graph queries at seven days. Keep rates tied to the displayed snapshot.
    graphSnapshotMinutes.value = Math.min(10080, minutes)
    graphNodes.value = result.nodes
    graphEdges.value = result.edges
    graphUpdatedAt = Date.now()
  } catch (error) {
    if (graphRequest === request && !signal?.aborted) graphError.value = true
    if (signal && !signal.aborted) throw error
  } finally {
    if (graphRequest === request) {
      graphRequest = undefined
      graphLoading.value = false
    }
  }
}

const graphLoop = usePollingTask({ category: 'service_graph', intervalMs: GRAPH_REFRESH_MS, run: ({ signal }) => loadGraphData(signal) })

function syncUrl() {
  const q: Record<string, string> = {}
  if (viewMode.value !== 'catalog') q.view = viewMode.value
  if (viewMode.value === 'funnels' && funnelSel.value) q.funnel = funnelSel.value.id
  router.replace({ query: q })
}

watch(viewMode, (mode) => {
  syncUrl()
  if (mode === 'graph') graphLoop.start()
  else graphLoop.stop()
  if (mode === 'funnels') loadFunnels()
  else loadServiceNames()
  // Catalog and Graph show the same snapshot. Funnels doesn't use it.
  if (mode !== 'funnels' && Date.now() - graphUpdatedAt >= GRAPH_REFRESH_MS) loadGraphData()
})

watch(graphMinutes, () => {
  graphUpdatedAt = 0
  if (viewMode.value !== 'funnels') loadGraphData()
})

onUnmounted(() => {
  graphLoop.stop()
  window.removeEventListener('keydown', onFvKey)
})

// ═══ Funnels tab ═══

const funnels        = ref<Funnel[]>([])
const funnelSel      = ref<Funnel | null>(null)
const listLoading    = ref(false)
const listError      = ref('')
const funnelSearch   = ref('')
const visibleFunnels = computed(() => {
  const term = funnelSearch.value.trim().toLowerCase()
  return funnels.value.filter(f => f.name.toLowerCase().includes(term))
})
const showFunnelForm = ref(false)
const funnelNewName  = ref('')
const funnelSteps    = ref<FunnelStep[]>([])
const funnelCreateErr = ref<string | null>(null)
const creating       = ref(false)
const deleteConfirm  = ref<Funnel | null>(null)
const deleting       = ref(false)
const deleteError    = ref('')

watch(funnelSel, syncUrl)

async function loadFunnels(id = funnelSel.value?.id ?? route.query.funnel) {
  if (listLoading.value) return
  listLoading.value = true
  listError.value = ''
  try {
    const res = await api.listFunnels()
    funnels.value = res.funnels ?? []
    funnelSel.value = funnels.value.find(f => f.id === id) ?? funnels.value[0] ?? null
  } catch (error) {
    listError.value = (error as Error).message || 'Try loading your saved funnels again.'
  } finally {
    listLoading.value = false
  }
}

function newFunnel() {
  loadServiceNames()
  funnelNewName.value = ''
  funnelSteps.value = [
    { label: 'Step 1', service_name: '', http_path_prefix: '' },
    { label: 'Step 2', service_name: '', http_path_prefix: '' },
  ]
  funnelCreateErr.value = null
  showFunnelForm.value = true
}

function addFunnelStep() {
  if (funnelSteps.value.length >= 10) return
  funnelSteps.value.push({ label: `Step ${funnelSteps.value.length + 1}`, service_name: '', http_path_prefix: '' })
}

function removeFunnelStep(i: number) {
  if (funnelSteps.value.length <= 2) return
  funnelSteps.value.splice(i, 1)
}

async function createFunnel() {
  funnelCreateErr.value = null
  if (!funnelNewName.value.trim()) { funnelCreateErr.value = 'Name required'; return }
  creating.value = true
  try {
    const steps = funnelSteps.value.map(s => ({
      label: s.label,
      ...(s.service_name    ? { service_name: s.service_name }       : {}),
      ...(s.http_path_prefix ? { http_path_prefix: s.http_path_prefix } : {}),
      ...(s.min_status_code  ? { min_status_code: Number(s.min_status_code) }  : {}),
      ...(s.max_status_code  ? { max_status_code: Number(s.max_status_code) }  : {}),
    })) as FunnelStep[]
    const { id } = await api.createFunnel({ name: funnelNewName.value.trim(), steps })
    showFunnelForm.value = false
    funnelSearch.value = ''
    await loadFunnels(id)
  } catch (e: unknown) {
    funnelCreateErr.value = (e as Error)?.message || 'Failed to create funnel'
  } finally {
    creating.value = false
  }
}

async function deleteFunnel() {
  if (!deleteConfirm.value) return
  const { id } = deleteConfirm.value
  deleting.value = true
  try {
    await api.deleteFunnel(id)
    funnels.value = funnels.value.filter(f => f.id !== id)
    funnelSearch.value = ''
    if (funnelSel.value?.id === id) funnelSel.value = funnels.value[0] ?? null
    deleteConfirm.value = null
  } catch (error) {
    deleteError.value = (error as Error).message || 'Could not delete this funnel.'
  } finally {
    deleting.value = false
  }
}

</script>

<template>
  <div class="services-view">
    <div class="services-header">
      <h1 class="services-title">Services</h1>
      <div class="header-controls">
        <div v-if="apmEnabled" class="view-toggle">
          <button class="toggle-btn" :class="{ active: viewMode === 'catalog' }" @click="viewMode = 'catalog'">Catalog</button>
          <button class="toggle-btn" :class="{ active: viewMode === 'graph' }" @click="viewMode = 'graph'">Graph</button>
          <button class="toggle-btn" :class="{ active: viewMode === 'funnels' }" @click="viewMode = 'funnels'">Funnels</button>
        </div>
        <div v-if="apmEnabled && viewMode === 'catalog'" class="catalog-controls">
          <div class="services-search">
            <span class="search-icon" aria-hidden="true">&#9029;</span>
            <input v-model="searchFilter" class="services-search-input" aria-label="Filter services" placeholder="Filter services..." />
          </div>
          <TimePicker v-model="catalogMinutes" />
        </div>
        <div v-if="apmEnabled && viewMode === 'graph'" class="graph-controls">
          <TimePicker v-model="graphMinutes" />
          <button class="refresh-btn" @click="loadGraphData()" :disabled="graphLoading">{{ graphLoading ? '...' : 'Refresh' }}</button>
        </div>
      </div>
    </div>

    <!-- APM-disabled notice: the Services page is derived from trace/span data. -->
    <EmptyState
      v-if="!apmEnabled"
      class="card"
      title="APM is disabled for this tenant"
      description="Enable the APM signal in Settings → Tenants to use the service catalog, dependency graph, and funnels."
      icon="!"
    />

    <!-- Catalog View -->
    <template v-if="apmEnabled && viewMode === 'catalog'">
      <EmptyState v-if="!namesLoaded" class="card" title="Loading services" description="Reading services from recent trace data." icon="◌" tone="loading" />

      <EmptyState
        v-else-if="catalogRows.length === 0 && !graphLoading"
        class="card"
        title="No services in this range"
        description="Try a wider time range or check that your services are sending traces."
      />

      <DataTable
        v-else
        class="catalog-table"
        :columns="catalogColumns"
        :rows="sortedCatalogRows"
        row-key="service_name"
        :sort-key="catSortKey"
        :sort-direction="catSortDir"
        clickable-rows
        @sort="onCatalogSort"
        @row-click="openService"
      >
        <template #cell-service_name="{ row }">
          <span class="svc-name-cell">
            <span class="svc-dot" :class="statsLoaded ? rowHealth(row.health) : 'loading'" />
            <span class="svc-name mono">{{ row.service_name }}</span>
          </span>
        </template>
        <template #cell-health="{ row }">
          <span v-if="statsLoaded" class="health-badge" :class="rowHealth(row.health)">{{ rowHealth(row.health) }}</span>
          <span v-else class="stat-placeholder"></span>
        </template>
        <template #cell-request_count="{ row }">
          <template v-if="statsLoaded">{{ formatCount(rowNumber(row.request_count)) }}</template>
          <span v-else class="stat-placeholder"></span>
        </template>
        <template #cell-error_count="{ row }">
          <template v-if="statsLoaded"><span :class="{ 'status-error': rowNumber(row.error_count) > 0 }">{{ formatCount(rowNumber(row.error_count)) }}</span></template>
          <span v-else class="stat-placeholder"></span>
        </template>
        <template #cell-error_rate="{ row }">
          <template v-if="statsLoaded"><span :class="{ 'status-error': rowNumber(row.error_rate) > 0.05, 'status-warn': rowNumber(row.error_rate) > 0.01 && rowNumber(row.error_rate) <= 0.05 }">{{ formatPercent(rowNumber(row.error_rate)) }}</span></template>
          <span v-else class="stat-placeholder"></span>
        </template>
        <template #cell-p50_ms="{ row }">
          <template v-if="statsLoaded"><span :class="latencyClass(rowNumber(row.p50_ms))">{{ formatMs(rowNumber(row.p50_ms)) }}</span></template>
          <span v-else class="stat-placeholder"></span>
        </template>
        <template #cell-p95_ms="{ row }">
          <template v-if="statsLoaded"><span :class="latencyClass(rowNumber(row.p95_ms))">{{ formatMs(rowNumber(row.p95_ms)) }}</span></template>
          <span v-else class="stat-placeholder"></span>
        </template>
        <template #cell-p99_ms="{ row }">
          <template v-if="statsLoaded"><span :class="latencyClass(rowNumber(row.p99_ms))">{{ formatMs(rowNumber(row.p99_ms)) }}</span></template>
          <span v-else class="stat-placeholder"></span>
        </template>
      </DataTable>
    </template>

    <!-- Graph View -->
    <template v-if="apmEnabled && viewMode === 'graph'">
      <p v-if="graphError && graphNodes.length" class="graph-notice" role="alert">Refresh failed. Showing the last successful service map.</p>
      <p v-else-if="graphMinutes > 10080" class="graph-notice" role="status">Service maps cover up to the last 7 days.</p>
      <EmptyState v-if="graphLoading && graphNodes.length === 0" class="card" title="Loading service map" description="Building dependencies from recent traces." icon="◌" tone="loading" />

      <EmptyState
        v-else-if="graphError && !graphNodes.length" class="card" tone="error"
        title="Could not load the service map" description="Use Refresh to try again."
      />
      <EmptyState
        v-else-if="graphNodes.length === 0"
        class="card"
        title="No service map in this range"
        description="Try a wider time range or check that your services are sending traces."
      />

      <ServiceMap v-else :nodes="graphNodes" :edges="graphEdges" :minutes="graphSnapshotMinutes"
        @open="openService({ service_name: $event })" />
    </template>

    <!-- Funnels View -->
    <template v-if="apmEnabled && viewMode === 'funnels'">
      <EmptyState v-if="listError" class="card" tone="error" title="Could not load funnels" :description="listError">
        <template #action><button class="fv-btn" @click="loadFunnels()">Retry</button></template>
      </EmptyState>
      <EmptyState v-else-if="listLoading" class="card" tone="loading" title="Loading funnels" />
      <EmptyState v-else-if="!funnelSel" class="card" title="No saved funnels"
        description="Compare trace counts across steps in a request, such as a checkout or sign-in.">
        <template v-if="canWrite" #action><button class="fv-btn fv-btn-primary" @click="newFunnel">New funnel</button></template>
      </EmptyState>

      <div v-else class="fv-layout card">
        <nav class="fv-sidebar" aria-label="Saved funnels">
          <div class="fv-sidebar-head">
            <h2>Saved funnels <span>{{ funnels.length }}</span></h2>
            <button v-if="canWrite" class="fv-new" aria-label="New funnel" @click="newFunnel">+ New</button>
          </div>
          <input v-if="funnels.length > 5" v-model="funnelSearch" class="fv-search" type="search"
            aria-label="Find a funnel" placeholder="Find a funnel…" />
          <div class="fv-items">
            <button v-for="f in visibleFunnels" :key="f.id" class="fv-item"
              :aria-current="funnelSel.id === f.id ? 'true' : undefined" @click="funnelSel = f">
              <span>{{ f.name }}</span><small>{{ f.steps.length }} steps</small>
            </button>
            <p v-if="!visibleFunnels.length" role="status">No matching funnels</p>
          </div>
        </nav>
        <TraceFunnelReport :funnel="funnelSel" @delete="deleteError = ''; deleteConfirm = funnelSel">
          <div class="fv-switch">
            <select v-model="funnelSel" aria-label="Choose funnel">
              <option v-for="f in funnels" :key="f.id" :value="f">{{ f.name }}</option>
            </select>
            <button v-if="canWrite" class="fv-new" aria-label="New funnel" @click="newFunnel">+ New</button>
          </div>
        </TraceFunnelReport>
      </div>
      <DeleteConfirmationModal :open="!!deleteConfirm" :title="`Delete ${deleteConfirm?.name}?`"
        description="This removes the saved funnel. Your traces will remain available."
        :busy="deleting" :error="deleteError" @cancel="deleteConfirm = null" @confirm="deleteFunnel" />

      <!-- Create funnel slide-out drawer -->
      <Transition name="fv-drawer">
        <div v-if="showFunnelForm && canWrite" class="fv-drawer-overlay" @click.self="showFunnelForm = false">
          <div class="fv-drawer">
            <div class="fv-drawer-header">
              <div class="fv-drawer-title-row">
                <h3 class="fv-drawer-title">New Funnel</h3>
                <button class="fv-drawer-close" @click="showFunnelForm = false" aria-label="Close">
                  <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                    <path d="M2 2l10 10M12 2L2 12" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
                  </svg>
                </button>
              </div>
            </div>
            <div class="fv-drawer-body">
              <div class="fv-form">
                <div class="fv-field">
                  <label class="fv-label">Name</label>
                  <input class="fv-input" v-model="funnelNewName" placeholder="e.g. Checkout flow" />
                </div>
                <div class="fv-steps">
                  <div v-for="(step, i) in funnelSteps" :key="i" class="fv-step-card">
                    <div class="fv-step-head">
                      <span class="fv-step-num">{{ i + 1 }}</span>
                      <button v-if="funnelSteps.length > 2" class="fv-step-rm" @click="removeFunnelStep(i)">✕</button>
                    </div>
                    <div class="fv-field"><label class="fv-label">Label</label><input class="fv-input" v-model="step.label" /></div>
                    <div class="fv-field">
                      <label class="fv-label">Service</label>
                      <input class="fv-input" v-model="step.service_name" placeholder="service-name"
                        list="fv-service-names" autocomplete="off" />
                    </div>
                    <div class="fv-field"><label class="fv-label">Path prefix</label><input class="fv-input mono" v-model="step.http_path_prefix" placeholder="/api/..." /></div>
                    <div class="fv-row2">
                      <div class="fv-field"><label class="fv-label">Min status</label><input class="fv-input" type="number" v-model.number="step.min_status_code" placeholder="200" /></div>
                      <div class="fv-field"><label class="fv-label">Max status</label><input class="fv-input" type="number" v-model.number="step.max_status_code" placeholder="299" /></div>
                    </div>
                  </div>
                </div>
                <button class="fv-add-step" @click="addFunnelStep" :disabled="funnelSteps.length >= 10">+ Add Step</button>
                <div v-if="funnelCreateErr" class="fv-err">{{ funnelCreateErr }}</div>
              </div>
            </div>
            <datalist id="fv-service-names">
              <option v-for="svc in serviceNames" :key="svc" :value="svc" />
            </datalist>
            <div class="fv-drawer-footer">
              <button class="fv-btn" @click="showFunnelForm = false">Cancel</button>
              <button class="fv-btn fv-btn-primary" :disabled="creating" @click="createFunnel">Create</button>
            </div>
          </div>
        </div>
      </Transition>
    </template>
  </div>
</template>

<style scoped src="../styles/views/ServicesView.css"></style>
