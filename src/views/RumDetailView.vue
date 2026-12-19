<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { useApi } from '../composables/useApi'
import type { RumVitalsSummary, RumPageStats, RumIssue, RumSessionSummary, RumSummary, Filter } from '../types'
import TimePicker from '../components/TimePicker.vue'
import DataTable from '../components/DataTable.vue'
import RumAppLayout from '../components/RumAppLayout.vue'
import { useTimeRangePreference } from '../composables/useTimeRangePreference'

const props = defineProps<{ appName: string }>()

const router = useRouter()
const route = useRoute()
const api = useApi()

// ═══ Controls ═══
const selectedPreset = useTimeRangePreference()

const timeRange = computed(() => {
  const to = new Date()
  const from = new Date(to.getTime() - selectedPreset.value * 60 * 1000)
  return { from: from.toISOString(), to: to.toISOString() }
})

const effectiveFilters = computed((): Filter[] => {
  return [{ field: 'AppName', op: '=', value: props.appName }]
})

// ═══ Data ═══
const loadingData = ref(false)
const vitals = ref<RumVitalsSummary[]>([])
const pages = ref<RumPageStats[]>([])
const errors = ref<RumIssue[]>([])
const sessions = ref<RumSessionSummary[]>([])
const summary = ref<RumSummary | null>(null)

// ═══ Formatters ═══
function formatCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return n.toString()
}

function rangeLabel(minutes: number): string {
  if (minutes < 60) return `${minutes}m`
  if (minutes < 1440) return `${minutes / 60}h`
  if (minutes === 1440) return '24h'
  return `${minutes / 1440}d`
}

function formatDuration(ms: number | null | undefined): string {
  if (ms == null || isNaN(ms)) return '—'
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`
  return `${ms.toFixed(0)}ms`
}

function formatVitalValue(name: string, value: number): string {
  if (name === 'CLS') return value.toFixed(3)
  if (value >= 1000) return `${(value / 1000).toFixed(2)}s`
  return `${value.toFixed(0)}ms`
}

function ratingColor(rating: string): string {
  if (rating === 'good') return 'var(--ok, #47b881)'
  if (rating === 'needs-improvement') return 'var(--warning, #eab308)'
  return 'var(--error, #e5584f)'
}

function vitalThresholds(name: string): { good: number; poor: number } {
  switch (name) {
    case 'LCP': return { good: 2500, poor: 4000 }
    case 'CLS': return { good: 0.1, poor: 0.25 }
    case 'INP': return { good: 200, poor: 500 }
    case 'FCP': return { good: 1800, poor: 3000 }
    case 'TTFB': return { good: 800, poor: 1800 }
    default: return { good: 100, poor: 300 }
  }
}

function vitalRating(name: string, value: number): string {
  const t = vitalThresholds(name)
  if (value <= t.good) return 'good'
  if (value <= t.poor) return 'needs-improvement'
  return 'poor'
}

// ═══ Help tooltip ═══
const vitalDescriptions: Record<string, { full: string; desc: string; good: string; poor: string }> = {
  LCP: { full: 'Largest Contentful Paint', desc: 'Time until the largest visible element finishes rendering. Measures perceived load speed.', good: '\u2264 2.5s', poor: '> 4s' },
  FCP: { full: 'First Contentful Paint', desc: 'Time until the browser renders the first piece of DOM content. Measures initial visual response.', good: '\u2264 1.8s', poor: '> 3s' },
  INP: { full: 'Interaction to Next Paint', desc: 'Latency from user input to the next visual update. Measures responsiveness.', good: '\u2264 200ms', poor: '> 500ms' },
  CLS: { full: 'Cumulative Layout Shift', desc: 'Sum of unexpected layout shift scores. Measures visual stability.', good: '\u2264 0.1', poor: '> 0.25' },
  TTFB: { full: 'Time to First Byte', desc: 'Time from navigation start until the first byte of the response. Measures server responsiveness.', good: '\u2264 800ms', poor: '> 1.8s' },
}

function getVitalP75(name: string): number {
  const v = vitals.value.find(v => v.VitalName === name)
  return v ? v.p75 : 0
}

const errorRatePct = computed(() => (summary.value?.error_rate ?? 0) * 100)

function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) + '...' : s
}

// ═══ Fetch data ═══
// Range changes can overlap; only the newest request may write.
let dataGeneration = 0

async function fetchData() {
  const generation = ++dataGeneration
  loadingData.value = true
  const req = { time_range: timeRange.value, filters: effectiveFilters.value }

  try {
    const [vitalsRes, pagesRes, errorsRes, sessionsRes, summaryRes] = await Promise.all([
      api.rumVitals(req).catch(() => ({ vitals: [] })),
      api.rumPages({ ...req, limit: 20 }).catch(() => ({ pages: [] })),
      api.rumErrors({ ...req, app_name: props.appName, limit: 10 }).catch(() => ({ errors: [] })),
      api.rumSessions({ ...req, app_name: props.appName, limit: 20 }).catch(() => ({ sessions: [] })),
      api.rumSummary({ ...req, app_name: props.appName }).catch(() => null),
    ])
    if (generation !== dataGeneration) return

    vitals.value = vitalsRes.vitals
    pages.value = pagesRes.pages
    errors.value = errorsRes.errors ?? []
    sessions.value = sessionsRes.sessions ?? []
    // Older APIs have no summary endpoint; keep the bar empty rather than wrong.
    summary.value = typeof summaryRes?.sessions === 'number' ? summaryRes : null
  } finally {
    if (generation === dataGeneration) loadingData.value = false
  }
}

function openSession(id: string) {
  router.push({ name: 'rum-session', params: { appName: props.appName, sessionId: id } })
}

function openError(fingerprint: string) {
  router.push({ name: 'rum-error', params: { appName: props.appName, fingerprint } })
}

// ═══ URL state sync ═══
function syncUrlState() {
  const query: Record<string, string> = {}
  if (selectedPreset.value !== 60) query.t = String(selectedPreset.value)
  router.replace({ query })
}

// ═══ Lifecycle ═══
let initializing = true

onMounted(() => {
  // Restore state from URL before first fetch
  const q = route.query
  // Session links from before the session page opened a drawer here.
  if (typeof q.session === 'string' && q.session) {
    router.replace({ name: 'rum-session', params: { appName: props.appName, sessionId: q.session } })
    return
  }
  if (q.t) {
    const t = parseInt(q.t as string, 10)
    if (t > 0) {
      selectedPreset.value = t
    }
  }

  fetchData()
  initializing = false
})

watch(selectedPreset, () => {
  if (initializing) return
  syncUrlState()
  fetchData()
})
</script>

<template>
  <RumAppLayout :app-name="appName">
    <template #controls>
      <span class="rum-window">Last {{ rangeLabel(selectedPreset) }}</span>
      <TimePicker v-model="selectedPreset" />
    </template>

    <!-- ═══ Loading indicator ═══ -->
    <div v-if="loadingData" class="loading-bar"></div>

    <!-- ═══ Top Metrics Bar ═══ -->
    <div class="metrics-bar" :class="{ dimmed: loadingData }">
      <div class="metric-item">
        <div class="metric-icon">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>
        </div>
        <div class="metric-label">p75 INP</div>
        <div class="metric-value">{{ formatVitalValue('INP', getVitalP75('INP')) }}</div>
      </div>
      <div class="metric-sep"></div>
      <div class="metric-item">
        <div class="metric-icon">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/></svg>
        </div>
        <div class="metric-label">p75 CLS</div>
        <div class="metric-value">{{ getVitalP75('CLS').toFixed(2) }}</div>
      </div>
      <div class="metric-sep"></div>
      <div class="metric-item">
        <div class="metric-icon">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
        </div>
        <div class="metric-label">Avg page load</div>
        <div class="metric-value">{{ summary ? formatDuration(summary.avg_load_ms) : '—' }}</div>
      </div>
      <div class="metric-sep"></div>
      <div class="metric-item">
        <div class="metric-icon metric-icon-error">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>
        </div>
        <div class="metric-label" title="Sessions with at least one error">Error rate</div>
        <div class="metric-value" :class="{ 'has-errors': errorRatePct > 0 }">{{ summary ? errorRatePct.toFixed(errorRatePct < 10 ? 1 : 0) : '—' }}<span v-if="summary" class="metric-unit">%</span></div>
      </div>
      <div class="metric-sep"></div>
      <div class="metric-item">
        <div class="metric-icon">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
        </div>
        <div class="metric-label">Users</div>
        <div class="metric-value">{{ summary ? formatCompact(summary.users) : '—' }}</div>
      </div>
      <div class="metric-sep"></div>
      <div class="metric-item">
        <div class="metric-icon">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>
        </div>
        <div class="metric-label">Sessions</div>
        <div class="metric-value">{{ summary ? formatCompact(summary.sessions) : '—' }}</div>
      </div>
    </div>

    <!-- ═══ Web Vitals + Pages/Errors Layout ═══ -->
    <div class="section-header-row">
      <div class="section-title">Web Vitals</div>
      <span class="section-context">p75 performance and rating distribution · last {{ rangeLabel(selectedPreset) }}</span>
    </div>

    <div class="main-layout" :class="{ dimmed: loadingData }">
      <!-- Left column: Web Vitals + Sessions -->
      <div class="main-col">
        <div class="vitals-list" v-if="vitals.length">
          <div v-for="v in vitals" :key="v.VitalName" class="vital-row" :class="'rating-' + vitalRating(v.VitalName, v.p75)">
            <div class="vital-row-top">
              <span class="vital-name vital-has-tip">
                {{ v.VitalName }}
                <div v-if="vitalDescriptions[v.VitalName]" class="vital-tip">
                  <div class="vital-tip-title">{{ vitalDescriptions[v.VitalName]!.full }}</div>
                  <div class="vital-tip-desc">{{ vitalDescriptions[v.VitalName]!.desc }}</div>
                  <div class="vital-tip-thresholds">
                    <span class="vh-good">Good: {{ vitalDescriptions[v.VitalName]!.good }}</span>
                    <span class="vh-poor">Poor: {{ vitalDescriptions[v.VitalName]!.poor }}</span>
                  </div>
                </div>
              </span>
              <span class="vital-p75-inline">{{ formatVitalValue(v.VitalName, v.p75) }}</span>
              <span class="vital-p75-label">p75</span>
              <span
                class="vital-badge"
                :style="{ background: ratingColor(vitalRating(v.VitalName, v.p75)) }"
              >
                {{ vitalRating(v.VitalName, v.p75) }}
              </span>
            </div>
            <div class="vital-bar">
              <div class="vital-bar-seg good" :style="{ width: v.good_pct + '%' }" :title="'Good: ' + v.good_pct.toFixed(1) + '%'"></div>
              <div class="vital-bar-seg needs-imp" :style="{ width: v.needs_improvement_pct + '%' }" :title="'Needs improvement: ' + v.needs_improvement_pct.toFixed(1) + '%'"></div>
              <div class="vital-bar-seg poor" :style="{ width: v.poor_pct + '%' }" :title="'Poor: ' + v.poor_pct.toFixed(1) + '%'"></div>
            </div>
            <div class="vital-pct-row">
              <span class="good-text">{{ v.good_pct.toFixed(0) }}% good</span>
              <span class="ni-text">{{ v.needs_improvement_pct.toFixed(0) }}% needs improvement</span>
              <span class="poor-text">{{ v.poor_pct.toFixed(0) }}% poor</span>
            </div>
          </div>
        </div>
        <div v-else class="empty-section muted">No web vitals data for this period.</div>

        <!-- Sessions -->
        <div class="stacked-panel">
          <div class="panel-head">
            <div>
              <div class="section-title">Sessions</div>
              <div class="panel-subtitle">Most recent browser sessions</div>
            </div>
            <RouterLink class="panel-count panel-link" :to="{ name: 'rum-sessions', params: { appName }, query: route.query }">All sessions</RouterLink>
          </div>
          <DataTable v-if="sessions.length" class="rum-table" bare>
            <thead>
              <tr>
                <th>Session</th>
                <th>User</th>
                <th>Browser</th>
                <th class="num">Pages</th>
                <th class="num">Errors</th>
                <th class="num">Duration</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="s in sessions"
                :key="s.SessionId"
                class="clickable-row"
                @click="openSession(s.SessionId)"
              >
                <td class="mono"><RouterLink :to="{ name: 'rum-session', params: { appName, sessionId: s.SessionId } }" @click.stop>{{ s.SessionId.slice(0, 8) }}…</RouterLink></td>
                <td>{{ s.UserId || '\u2014' }}</td>
                <td>{{ s.browser }}</td>
                <td class="num">{{ s.page_count }}</td>
                <td class="num" :class="{ 'has-errors': s.error_count > 0 }">{{ s.error_count }}</td>
                <td class="num">{{ s.duration_s.toFixed(1) }}s</td>
              </tr>
            </tbody>
          </DataTable>
          <div v-else class="empty-section muted">No sessions in this period.</div>
        </div>
      </div>

      <!-- Right column: Top Pages + Errors -->
      <div class="main-col">
        <!-- Top Pages -->
        <div class="stacked-panel">
          <div class="panel-head">
            <div>
              <div class="section-title">Top pages</div>
              <div class="panel-subtitle">Where users are spending time in the app</div>
            </div>
            <span class="panel-count">{{ pages.length }} routes</span>
          </div>
          <DataTable v-if="pages.length" class="rum-table" bare>
            <thead>
              <tr>
                <th>Page</th>
                <th class="num">Views</th>
                <th class="num">Sessions</th>
                <th class="num">Avg Load</th>
                <th class="num">Errors</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="p in pages.slice(0, 10)" :key="p.PagePath">
                <td class="mono page-cell" :title="p.PagePath">{{ truncate(p.PagePath, 30) }}</td>
                <td class="num">{{ formatCompact(p.views) }}</td>
                <td class="num">{{ formatCompact(p.unique_sessions) }}</td>
                <td class="num">{{ formatDuration(p.avg_load_ms) }}</td>
                <td class="num" :class="{ 'has-errors': p.error_count > 0 }">{{ p.error_count }}</td>
              </tr>
            </tbody>
          </DataTable>
          <div v-else class="empty-section muted">No page data.</div>
        </div>

        <!-- Errors -->
        <div class="stacked-panel">
          <div class="panel-head">
            <div>
              <div class="section-title">Errors</div>
              <div class="panel-subtitle">Active client-side issues</div>
            </div>
            <RouterLink class="panel-count panel-link" :to="{ name: 'rum-errors', params: { appName }, query: route.query }">All errors</RouterLink>
          </div>
          <DataTable v-if="errors.length" class="rum-table" bare>
            <thead>
              <tr>
                <th>Message</th>
                <th class="num">Count</th>
                <th class="num">Sessions</th>
                <th>Type</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="e in errors" :key="e.fingerprint" class="clickable-row" @click="openError(e.fingerprint)">
                <td class="mono err-cell" :title="e.message"><RouterLink :to="{ name: 'rum-error', params: { appName, fingerprint: e.fingerprint } }" @click.stop>{{ truncate(e.message, 40) }}</RouterLink></td>
                <td class="num">{{ formatCompact(e.count) }}</td>
                <td class="num">{{ e.sessions }}</td>
                <td class="mono">{{ e.error_type || '\u2014' }}</td>
              </tr>
            </tbody>
          </DataTable>
          <div v-else class="empty-section muted">No errors in this period.</div>
        </div>
      </div>
    </div>

  </RumAppLayout>
</template>

<style scoped src="../styles/views/RumDetailView.css"></style>
