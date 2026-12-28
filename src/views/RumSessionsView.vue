<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import DataTable from '../components/DataTable.vue'
import EmptyState from '../components/EmptyState.vue'
import RumAppLayout from '../components/RumAppLayout.vue'
import TimePicker from '../components/TimePicker.vue'
import { useApi } from '../composables/useApi'
import { useRumTimeRange } from '../composables/useRumTimeRange'
import { useTenant } from '../composables/useTenant'
import type { RumSessionSummary } from '../types'
import {
  mergeSessionLists,
  SESSION_FILTER_FIELDS,
  SESSION_SORTS,
  sessionsRequests,
  sessionStateFromQuery,
  sessionStateToQuery,
  watchedSessions,
  type SessionFilterState,
} from '../lib/rumSessions'
import { formatDurationMs } from '../lib/rumTime'
import { parseUtcTimestamp } from '../lib/utcTimestamp'

const props = defineProps<{ appName: string }>()
const route = useRoute()
const router = useRouter()
const api = useApi()
const { activeTenant } = useTenant()
const { minutes, timeRange } = useRumTimeRange()

const PAGE_SIZE = 50
const sortLabels: Record<string, string> = { recent: 'Most recent', errors: 'Most errors', frustration: 'Most frustration', duration: 'Longest', activity: 'Most active' }
const flagLabels = { has_error: 'Has error', has_replay: 'Has replay', has_frustration: 'Has frustration' } as const
const timeFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

const state = computed(() => sessionStateFromQuery(route.query))
// Text filters are edited locally and applied on submit, so typing does not query per keystroke.
const draft = ref<SessionFilterState['values']>({})
watch(() => state.value.values, values => { draft.value = { ...values } }, { immediate: true })

const sessions = ref<RumSessionSummary[]>([])
const total = ref<number | null>(null)
const page = ref(0)
const loading = ref(false)
const failed = ref(false)
const watched = ref(watchedSessions())

/** Any change also applies the typed filters, so toggling a checkbox does not drop them. */
function apply(next: Partial<SessionFilterState> = {}) {
  void router.replace({ query: sessionStateToQuery({ ...state.value, values: { ...draft.value }, ...next }, route.query) })
}

function togglePreset() {
  apply(state.value.preset ? { preset: '' } : { preset: 'frustration' })
}

// Reset with the committed filters, before the request watcher can read the old offset.
watch([() => props.appName, activeTenant, timeRange, () => JSON.stringify(state.value)], () => {
  page.value = 0
}, { flush: 'sync' })

const requests = computed(() => sessionsRequests(props.appName, state.value, timeRange.value, page.value, PAGE_SIZE))

// Keyed on the request body: a query change that leaves the request alone (such as `t` catching up) does not refetch.
watch([() => JSON.stringify(requests.value), activeTenant], async (_value, _old, onCleanup) => {
  let current = true
  onCleanup(() => { current = false })
  loading.value = true
  failed.value = false
  try {
    const results = await Promise.all(requests.value.map(request => api.rumSessions(request)))
    if (!current) return
    sessions.value = results.length > 1 ? mergeSessionLists(results.map(result => result.sessions ?? []), PAGE_SIZE) : results[0]!.sessions ?? []
    total.value = results.length > 1 ? null : results[0]!.total ?? null
    watched.value = watchedSessions()
  } catch {
    if (current) failed.value = true
  } finally {
    if (current) loading.value = false
  }
}, { immediate: true })

const hasNext = computed(() => !state.value.preset && (total.value !== null ? (page.value + 1) * PAGE_SIZE < total.value : sessions.value.length === PAGE_SIZE))

function startedAt(session: RumSessionSummary): string {
  const ms = parseUtcTimestamp(session.start || session.first_seen || '')
  return Number.isFinite(ms) ? timeFormat.format(ms) : '—'
}

function openSession(session: RumSessionSummary) {
  void router.push({ name: 'rum-session', params: { appName: props.appName, sessionId: session.session_id } })
}
</script>

<template>
  <RumAppLayout :app-name="appName">
    <template #controls>
      <TimePicker v-model="minutes" />
    </template>

    <section class="rum-section" aria-labelledby="rum-sessions-title">
      <header class="rum-section-head">
        <div>
          <h2 id="rum-sessions-title">Sessions</h2>
          <p>Find the sessions worth watching. Filters apply to any event in the session.</p>
        </div>
        <button type="button" class="rum-btn" :aria-pressed="state.preset === 'frustration'" @click="togglePreset">
          Frustration signals
        </button>
      </header>

      <form class="rum-toolbar" @submit.prevent="apply()">
        <label v-for="field in SESSION_FILTER_FIELDS" :key="field.key" class="rum-field">
          <span>{{ field.label }}</span>
          <input v-model="draft[field.key]" class="rum-input" type="search" :placeholder="field.key === 'page' ? '/checkout' : 'Any'" />
        </label>
        <div class="rum-field">
          <span>Sort</span>
          <select class="rum-input" :value="state.preset ? 'frustration' : state.sort" :disabled="!!state.preset" aria-label="Sort sessions" @change="apply({ sort: ($event.target as HTMLSelectElement).value as SessionFilterState['sort'] })">
            <option v-for="sort in SESSION_SORTS" :key="sort" :value="sort">{{ sortLabels[sort] }}</option>
          </select>
        </div>
        <div class="rum-checks" role="group" aria-label="Session signals">
          <label v-for="(label, flag) in flagLabels" :key="flag" class="rum-check">
            <input type="checkbox" :checked="!!state.flags[flag]" @change="apply({ flags: { ...state.flags, [flag]: ($event.target as HTMLInputElement).checked } })" />
            {{ label }}
          </label>
        </div>
        <button type="submit" class="rum-btn rum-btn-primary">Apply</button>
      </form>
      <p v-if="state.preset" class="rum-note">Showing sessions with frustration or errors, most frustrated first (top {{ PAGE_SIZE }}).</p>

      <div class="rum-panel">
        <EmptyState v-if="failed" title="Could not load sessions" tone="error" compact />
        <DataTable v-else class="rum-list" bare>
          <thead>
            <tr>
              <th scope="col"><span class="sr-only">Watched</span></th>
              <th scope="col">Started</th>
              <th scope="col">User</th>
              <th scope="col">Entry → exit</th>
              <th scope="col">Browser</th>
              <th scope="col">Country</th>
              <th scope="col" class="rum-num">Pages</th>
              <th scope="col" class="rum-num">Errors</th>
              <th scope="col" class="rum-num">Frustration</th>
              <th scope="col" class="rum-num">Duration</th>
              <th scope="col">Replay</th>
            </tr>
          </thead>
          <tbody :aria-busy="loading">
            <tr v-for="session in sessions" :key="session.session_id" class="rum-row-link" @click="openSession(session)">
              <td><span v-if="!watched.has(session.session_id)" class="rum-dot" title="Not watched yet"><span class="sr-only">Not watched yet</span></span></td>
              <td class="rum-mono">
                <RouterLink :to="{ name: 'rum-session', params: { appName, sessionId: session.session_id } }" @click.stop>{{ startedAt(session) }}</RouterLink>
              </td>
              <td>{{ session.user_id || session.UserId || 'Anonymous' }}</td>
              <td class="rum-mono rum-ellipsis" :title="`${session.entry_page} → ${session.exit_page}`">{{ session.entry_page || '—' }}<template v-if="session.exit_page && session.exit_page !== session.entry_page"> → {{ session.exit_page }}</template></td>
              <td>{{ [session.browser, session.os, session.device].filter(Boolean).join(' · ') || '—' }}</td>
              <td>{{ session.country || '—' }}</td>
              <td class="rum-num">{{ session.page_views ?? session.page_count }}</td>
              <td class="rum-num" :class="{ 'rum-error-text': session.error_count > 0 }">{{ session.error_count }}</td>
              <td class="rum-num" :class="{ 'rum-warn-text': session.frustration_count > 0 }">{{ session.frustration_count ?? 0 }}</td>
              <td class="rum-num">{{ formatDurationMs(session.duration_ms ?? session.duration_s * 1000) }}</td>
              <td><span v-if="session.has_replay" class="rum-badge">Replay</span></td>
            </tr>
          </tbody>
        </DataTable>
        <EmptyState
          v-if="!failed && !loading && !sessions.length"
          title="No sessions match"
          description="Widen the time range or clear a filter."
          compact
        />
        <div v-if="page > 0 || hasNext" class="rum-pager">
          <button type="button" class="rum-btn" :disabled="page === 0 || loading" @click="page--">Previous</button>
          <span>Page {{ page + 1 }}<template v-if="total !== null"> of {{ Math.max(1, Math.ceil(total / PAGE_SIZE)) }}</template></span>
          <button type="button" class="rum-btn" :disabled="!hasNext || loading" @click="page++">Next</button>
        </div>
      </div>
    </section>
  </RumAppLayout>
</template>

<style src="../styles/views/RumPages.css"></style>
