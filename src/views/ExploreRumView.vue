<script setup lang="ts">
import { useAuth } from '../composables/useAuth'
import { onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import DataTable from '../components/DataTable.vue'
import EmptyState from '../components/EmptyState.vue'
import ExploreSearchToolbar from '../components/ExploreSearchToolbar.vue'
import TimePicker from '../components/TimePicker.vue'
import { useApi } from '../composables/useApi'
import { useTenant } from '../composables/useTenant'
import { useTimeRangePreference } from '../composables/useTimeRangePreference'
import type { Filter, RumRecord } from '../types'
import { parseSearchQuery } from '../lib/searchQuery'
import { formatDurationMs, nsToMs } from '../lib/rumTime'

const { isGuest } = useAuth()
const route = useRoute()
const router = useRouter()
const api = useApi()
const { activeTenant } = useTenant()
const minutes = useTimeRangePreference()

const PAGE_SIZE = 100
const timeFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })

const apps = ref<string[]>([])
const app = ref(typeof route.query.app === 'string' ? route.query.app : '')
const searchText = ref(typeof route.query.q === 'string' ? route.query.q : '')
const rows = ref<RumRecord[]>([])
const loading = ref(false)
const failed = ref(false)
const hint = ref('')
const hasMore = ref(false)
const shareCopied = ref(false)
let generation = 0

function setMode(mode: 'spans' | 'logs' | 'rum') {
  if (mode === 'spans') void router.push({ name: 'explore', query: { mode: 'traces' } })
  else if (mode === 'logs') void router.push({ name: 'explore', query: { mode: 'logs' } })
}

async function search(append = false) {
  const parsed = parseSearchQuery(searchText.value)
  hint.value = parsed.text.length ? `Free text is not supported for RUM events; ignored "${parsed.text.join(' ')}". Use field=value, for example event_type=error.` : ''
  const filters: Filter[] = [...(app.value ? [{ field: 'AppName', op: '=', value: app.value }] : []), ...parsed.filters]
  void router.replace({ query: { q: searchText.value.trim() || undefined, app: app.value || undefined } })
  const current = ++generation
  const to = new Date()
  loading.value = true
  failed.value = false
  try {
    const res = await api.queryRumEvents({
      time_range: { from: new Date(to.getTime() - minutes.value * 60_000).toISOString(), to: to.toISOString() },
      filters,
      limit: PAGE_SIZE,
      offset: append ? rows.value.length : 0,
    })
    if (current !== generation) return
    rows.value = append ? [...rows.value, ...res.rows] : res.rows
    hasMore.value = res.rows.length === PAGE_SIZE
  } catch {
    if (current === generation) failed.value = true
  } finally {
    if (current === generation) loading.value = false
  }
}

function eventText(row: RumRecord): string {
  switch (row.EventType) {
    case 'error':
    case 'console': return row.ErrorMessage
    case 'web_vital': return `${row.VitalName} ${row.VitalName === 'CLS' ? row.VitalValue.toFixed(3) : formatDurationMs(row.VitalValue)}`
    case 'interaction':
    case 'frustration': return row.InteractionTarget || row.EventName
    case 'resource': return row.EventName
    default: return row.EventName || row.PagePath
  }
}

function sessionLink(row: RumRecord) {
  return { name: 'rum-session', params: { appName: row.AppName, sessionId: row.SessionId }, query: { at: String(nsToMs(row.Timestamp)) } }
}

async function share() {
  try {
    await navigator.clipboard.writeText(window.location.href)
    shareCopied.value = true
    setTimeout(() => { shareCopied.value = false }, 1500)
  } catch { /* clipboard unavailable */ }
}

onMounted(async () => {
  try {
    apps.value = (await api.rumApps()).apps.map(entry => entry.AppName)
  } catch { /* the app picker stays empty */ }
})

watch([minutes, activeTenant, app], () => search(), { immediate: true })
</script>

<template>
  <div class="rum-section rum-explore">
    <div class="search-section">
      <ExploreSearchToolbar
        view-mode="rum"
        :live="false"
        :share-copied="shareCopied"
        @set-mode="setMode"
        @share="share"
      >
        <template #time>
          <TimePicker v-model="minutes" />
        </template>
      </ExploreSearchToolbar>
    </div>

    <form class="rum-toolbar" role="search" @submit.prevent="search()">
      <label class="rum-field">
        <span>App</span>
        <select v-model="app" class="rum-input">
          <option value="">All apps</option>
          <option v-for="name in apps" :key="name" :value="name">{{ name }}</option>
        </select>
      </label>
      <label class="rum-field rum-explore-search">
        <span>Filters</span>
        <input v-model="searchText" class="rum-input rum-mono" type="search" placeholder="event_type=error page_path=/checkout browser_name=Chrome" aria-describedby="rum-explore-hint" />
      </label>
      <button type="submit" class="rum-btn rum-btn-primary">Search</button>
    </form>
    <p id="rum-explore-hint" class="rum-note" :class="{ 'rum-warn-text': hint }">
      {{ hint || 'Filter on any RUM field with =, !=, >, <, or ~ (LIKE): event_type, page_path, session_id, user_id, error_message, browser_name, device_type, environment, trace_id.' }}
    </p>

    <div class="rum-panel">
      <EmptyState v-if="failed" title="The RUM search failed" description="Check the filter fields and try again." tone="error" compact />
      <DataTable v-else class="rum-list" bare>
        <thead>
          <tr>
            <th scope="col">Time</th>
            <th scope="col">App</th>
            <th scope="col">Type</th>
            <th scope="col">Event</th>
            <th scope="col">Page</th>
            <th scope="col">User</th>
            <th v-if="!isGuest" scope="col">Session</th>
            <th scope="col">Trace</th>
          </tr>
        </thead>
        <tbody :aria-busy="loading">
          <tr v-for="(row, index) in rows" :key="`${row.SessionId}:${row.Timestamp}:${index}`">
            <td class="rum-mono">{{ timeFormat.format(nsToMs(row.Timestamp)) }}</td>
            <td>{{ row.AppName }}</td>
            <td><span class="rum-badge" :class="{ 'rum-badge-error': row.EventType === 'error', 'rum-badge-warn': row.EventType === 'frustration' }">{{ row.EventType }}</span></td>
            <td class="rum-mono rum-ellipsis" :title="eventText(row)">{{ eventText(row) || '—' }}</td>
            <td class="rum-mono rum-ellipsis" :title="row.PagePath">{{ row.PagePath || '—' }}</td>
            <td>{{ row.UserId || '—' }}</td>
            <td v-if="!isGuest"><RouterLink v-if="row.SessionId && row.AppName" :to="sessionLink(row)">Open</RouterLink></td>
            <td><RouterLink v-if="row.TraceId" :to="{ name: 'trace', params: { traceId: row.TraceId } }">View</RouterLink></td>
          </tr>
        </tbody>
      </DataTable>
      <EmptyState v-if="!failed && !loading && !rows.length" title="No RUM events match" description="Widen the time range or remove a filter." compact />
      <div v-if="hasMore" class="rum-pager">
        <button type="button" class="rum-btn" :disabled="loading" @click="search(true)">Load more</button>
      </div>
    </div>
  </div>
</template>

<style src="../styles/views/RumPages.css"></style>
<style scoped>
.search-section { display: flex; flex-direction: column; gap: var(--sp-2); }
.rum-explore-search { flex: 1 1 420px; }
.rum-explore-search .rum-input { width: 100%; }
</style>
