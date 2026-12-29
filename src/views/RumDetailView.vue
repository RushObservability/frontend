<script setup lang="ts">
import { ref, computed, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useApi } from '../composables/useApi'
import type { RumAppOverview } from '../types'
import { formatDurationMs } from '../lib/rumTime'
import { filtersToSearch } from '../lib/searchQuery'
import { formatVitalValue, vitalRating, vitals } from '../lib/rumVitals'
import EmptyState from '../components/EmptyState.vue'
import ReportRefresh from '../components/ReportRefresh.vue'
import TimePicker from '../components/TimePicker.vue'
import DataTable from '../components/DataTable.vue'
import RumAppLayout from '../components/RumAppLayout.vue'
import { useRumTimeRange } from '../composables/useRumTimeRange'
import { useTenant } from '../composables/useTenant'

const props = defineProps<{ appName: string }>()

const router = useRouter()
const route = useRoute()
const api = useApi()

const { activeTenant } = useTenant()
const { minutes, timeRange, refresh } = useRumTimeRange()
const pageStart = ref(0)
const showGuide = ref(false)
const loadingData = ref(false)
const overview = shallowRef<RumAppOverview>()
const summary = computed(() => {
  const totals = overview.value?.summary
  return typeof totals?.sessions === 'number' ? totals : null
})

watch([() => props.appName, timeRange, activeTenant], async ([appName, range, tenant], previous, onCleanup) => {
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  if (appName !== previous?.[0] || tenant !== previous?.[2]) {
    overview.value = undefined
  }
  loadingData.value = true
  const result = await api.rumAppOverview(appName, range, controller.signal).catch(() => undefined)
  if (controller.signal.aborted) return
  pageStart.value = 0
  overview.value = result
  loadingData.value = false
}, { immediate: true })

const ratingLabels = { good: 'Good', 'needs-improvement': 'Needs improvement', poor: 'Poor', unknown: 'Unrated' }
const vitalRows = computed(() => (overview.value?.vitals ?? []).map(row => ({
  ...row,
  guide: vitals[row.VitalName],
  rating: vitalRating(row.VitalName, row.p75),
})))

const pageLimit = 5
const maxViews = computed(() => Math.max(1, ...(overview.value?.pages ?? []).map(row => row.views)))
const pages = computed(() => (overview.value?.pages ?? []).slice(pageStart.value, pageStart.value + pageLimit).map(row => ({
  ...row,
  search: filtersToSearch([{ field: 'page_path', op: '=', value: row.PagePath }]).search,
})))

function percent(value: number | undefined) {
  return value == null || !Number.isFinite(value) ? '—' : `${Number(value.toFixed(1))}%`
}

function loadTime(ms: number) {
  // The summary returns zero if no pageview supplied a load time.
  return ms > 0 ? formatDurationMs(ms) : '—'
}

function sessionLink(sessionId: string) {
  return { name: 'rum-session', params: { appName: props.appName, sessionId } }
}

function errorLink(fingerprint: string) {
  return { name: 'rum-error', params: { appName: props.appName, fingerprint } }
}
</script>

<template>
  <RumAppLayout :app-name="appName">
    <template #controls>
      <TimePicker v-model="minutes" />
      <ReportRefresh :disabled="loadingData" @click="refresh" />
    </template>

    <EmptyState v-if="!overview && loadingData" title="Loading app overview…" tone="loading" compact />
    <EmptyState v-else-if="!overview" title="Could not load the app overview" tone="error" compact>
      <template #action><button class="text-link" @click="refresh">Retry</button></template>
    </EmptyState>

    <div v-else class="overview" :aria-busy="loadingData">
      <EmptyState v-if="!summary" title="Could not load the summary" tone="error" compact />
      <p v-else-if="!summary.sessions" class="session-note">
        <span v-if="overview.pages?.length || overview.vitals?.length">
          These events have no session ID, so session metrics are unavailable.
        </span>
        <span v-else>No sessions recorded. Try a longer time range.</span>
      </p>
      <dl v-else class="activity" aria-label="Session activity">
        <div>
          <dt>Sessions</dt>
          <dd>
            <RouterLink :to="{ name: 'rum-sessions', params: { appName }, query: route.query }">
              {{ summary.sessions.toLocaleString() }}
            </RouterLink>
          </dd>
        </div>
        <div><dt>Users</dt><dd>{{ summary.users?.toLocaleString() ?? '—' }}</dd></div>
        <div><dt>Page views</dt><dd>{{ summary.page_views?.toLocaleString() ?? '—' }}</dd></div>
        <div><dt>Avg. page load</dt><dd>{{ loadTime(summary.avg_load_ms) }}</dd></div>
        <div><dt>Bounce rate</dt><dd>{{ percent(summary.bounce_rate * 100) }}</dd></div>
        <div>
          <dt>Sessions with errors</dt>
          <dd>
            <RouterLink
              :class="{ errors: summary.error_rate > 0 }"
              :to="{ name: 'rum-sessions', params: { appName }, query: { t: route.query.t, has_error: '1' } }"
            >{{ percent(summary.error_rate * 100) }}</RouterLink>
            <small v-if="summary.error_sessions != null">{{ summary.error_sessions.toLocaleString() }} of {{ summary.sessions.toLocaleString() }}</small>
          </dd>
        </div>
      </dl>

      <div class="performance">
        <section aria-labelledby="vitals-heading">
          <header class="section-heading">
            <h2 id="vitals-heading">Web Vitals</h2>
            <button v-if="vitalRows.length" class="text-link" :aria-expanded="showGuide" @click="showGuide = !showGuide">
              {{ showGuide ? 'Hide thresholds' : 'Show thresholds' }}
            </button>
          </header>
          <DataTable v-if="vitalRows.length" class="vitals-table" bare>
            <thead>
              <tr>
                <th>Metric</th>
                <th title="75th percentile">p75</th>
                <th>
                  <span class="distribution-key"><span>Good</span><span>Needs work</span><span>Poor</span></span>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="v in vitalRows" :key="v.VitalName">
                <td>
                  <strong>{{ v.VitalName }}</strong>
                  <span class="detail">{{ v.guide?.name }}</span>
                  <p v-if="showGuide && v.guide" class="explanation">{{ v.guide.description }}</p>
                </td>
                <td>
                  <span class="measurement">{{ formatVitalValue(v.VitalName, v.p75) }}</span>
                  <span class="rating" :class="v.rating">{{ ratingLabels[v.rating] }}</span>
                </td>
                <td>
                  <div class="distribution" aria-hidden="true">
                    <i :style="{ width: v.good_pct + '%' }"></i>
                    <i :style="{ width: v.needs_improvement_pct + '%' }"></i>
                    <i :style="{ width: v.poor_pct + '%' }"></i>
                  </div>
                  <div class="shares">
                    <span>{{ percent(v.good_pct) }}<span class="share-label"> good</span></span>
                    <span>{{ percent(v.needs_improvement_pct) }}<span class="share-label"> needs work</span></span>
                    <span>{{ percent(v.poor_pct) }}<span class="share-label"> poor</span></span>
                  </div>
                  <p v-if="showGuide && v.guide" class="explanation">
                    Good ≤ {{ formatVitalValue(v.VitalName, v.guide.good) }} · Poor &gt; {{ formatVitalValue(v.VitalName, v.guide.poor) }}
                  </p>
                </td>
              </tr>
            </tbody>
          </DataTable>
          <EmptyState v-else-if="!overview.vitals" title="Could not load web vitals" tone="error" compact />
          <p v-else class="blank">No Web Vitals recorded in this period.</p>
        </section>

        <section aria-labelledby="pages-heading">
          <header class="section-heading">
            <h2 id="pages-heading">Top pages</h2>
            <div v-if="overview.pages && overview.pages.length > pageLimit" class="page-controls">
              <span aria-live="polite">{{ pageStart + 1 }}–{{ pageStart + pages.length }} of {{ overview.pages.length }}</span>
              <button aria-label="Previous pages" :disabled="!pageStart" @click="pageStart -= pageLimit">‹</button>
              <button aria-label="Next pages" :disabled="pageStart + pageLimit >= overview.pages.length" @click="pageStart += pageLimit">›</button>
            </div>
          </header>
          <DataTable v-if="pages.length" class="pages-table" :class="{ 'no-sessions': summary?.sessions === 0 }" bare>
            <thead>
              <tr>
                <th>Page</th>
                <th class="num">Views</th>
                <th v-if="summary?.sessions !== 0" class="num">Sessions</th>
                <th class="num">Avg. load</th>
                <th class="num">Errors</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="p in pages" :key="p.PagePath">
                <td>
                  <RouterLink
                    v-if="p.search" class="path" :title="'Explore events for ' + p.PagePath"
                    :to="{ name: 'explore-rum', query: { app: appName, q: p.search } }"
                  >{{ p.PagePath }}</RouterLink>
                  <span v-else class="path">{{ p.PagePath || 'Unknown page' }}</span>
                </td>
                <td class="num" data-label="Views">
                  <span class="volume" :style="{ '--digits': maxViews.toLocaleString().length + 'ch' }">
                    <span aria-hidden="true"><i :style="{ width: p.views / maxViews * 100 + '%' }"></i></span>
                    {{ p.views.toLocaleString() }}
                  </span>
                </td>
                <td v-if="summary?.sessions !== 0" class="num" data-label="Sessions">{{ p.unique_sessions.toLocaleString() }}</td>
                <td class="num" data-label="Avg. load">{{ loadTime(p.avg_load_ms) }}</td>
                <td class="num" data-label="Errors" :class="{ errors: p.error_count > 0 }">{{ p.error_count.toLocaleString() }}</td>
              </tr>
            </tbody>
          </DataTable>
          <EmptyState v-else-if="!overview.pages" title="Could not load top pages" tone="error" compact />
          <p v-else class="blank">No page views in this period.</p>
        </section>
      </div>

      <section class="activity-section" aria-labelledby="errors-heading">
        <header class="section-heading">
          <h2 id="errors-heading">Errors</h2>
          <span v-if="overview.errors?.length === 0">No errors in this period.</span>
          <RouterLink :to="{ name: 'rum-errors', params: { appName }, query: route.query }">All errors <span aria-hidden="true">→</span></RouterLink>
        </header>
        <DataTable v-if="overview.errors?.length" class="errors-table" bare>
          <thead>
            <tr><th>Message</th><th>Type</th><th class="num">Occurrences</th><th class="num">Sessions</th></tr>
          </thead>
          <tbody>
            <tr v-for="e in overview.errors" :key="e.fingerprint" class="clickable" @click="router.push(errorLink(e.fingerprint))">
              <td><RouterLink :to="errorLink(e.fingerprint)" @click.stop>{{ e.message || 'Unknown error' }}</RouterLink></td>
              <td data-label="Type">{{ e.error_type || '—' }}</td>
              <td class="num errors" data-label="Occurrences">{{ e.count.toLocaleString() }}</td>
              <td class="num" data-label="Sessions">{{ e.sessions.toLocaleString() }}</td>
            </tr>
          </tbody>
        </DataTable>
        <EmptyState v-else-if="!overview.errors" title="Could not load errors" tone="error" compact />
      </section>

      <section class="activity-section" aria-labelledby="sessions-heading">
        <header class="section-heading">
          <h2 id="sessions-heading">Recent sessions</h2>
          <span v-if="overview.sessions?.length === 0">No sessions in this period.</span>
          <RouterLink :to="{ name: 'rum-sessions', params: { appName }, query: route.query }">All sessions <span aria-hidden="true">→</span></RouterLink>
        </header>
        <DataTable v-if="overview.sessions?.length" class="sessions-table" bare>
          <thead>
            <tr><th>Session</th><th>User</th><th>Browser</th><th class="num">Pages</th><th class="num">Errors</th><th class="num">Duration</th></tr>
          </thead>
          <tbody>
            <tr v-for="s in overview.sessions" :key="s.SessionId" class="clickable" @click="router.push(sessionLink(s.SessionId))">
              <td><RouterLink :to="sessionLink(s.SessionId)" :title="s.SessionId" @click.stop>{{ s.SessionId }}</RouterLink></td>
              <td data-label="User">{{ s.UserId || '—' }}</td>
              <td data-label="Browser">{{ s.browser || '—' }}</td>
              <td class="num" data-label="Pages">{{ s.page_count }}</td>
              <td class="num" data-label="Errors" :class="{ errors: s.error_count > 0 }">{{ s.error_count }}</td>
              <td class="num" data-label="Duration">{{ formatDurationMs(s.duration_s * 1000) }}</td>
            </tr>
          </tbody>
        </DataTable>
        <EmptyState v-else-if="!overview.sessions" title="Could not load sessions" tone="error" compact />
      </section>
    </div>
  </RumAppLayout>
</template>

<style scoped src="../styles/views/RumDetailView.css"></style>
