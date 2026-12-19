<script setup lang="ts">
import { ref, watch } from 'vue'
import DataTable from '../components/DataTable.vue'
import EmptyState from '../components/EmptyState.vue'
import RumAppLayout from '../components/RumAppLayout.vue'
import RumStackTrace from '../components/RumStackTrace.vue'
import { useApi } from '../composables/useApi'
import { useAuth } from '../composables/useAuth'
import type { RumIssueDetail, RumIssueOccurrence, RumIssueStatus } from '../types'
import { parseUtcTimestamp } from '../lib/utcTimestamp'

const props = defineProps<{ appName: string; fingerprint: string }>()
const api = useApi()
const { canWrite } = useAuth()

const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })
const actions: Array<{ status: RumIssueStatus; label: string }> = [
  { status: 'resolved', label: 'Resolve' },
  { status: 'ignored', label: 'Ignore' },
  { status: 'active', label: 'Reopen' },
]

const issue = ref<RumIssueDetail | null>(null)
const loading = ref(true)
const failed = ref(false)
const saving = ref(false)
const saveError = ref('')

watch(() => [props.appName, props.fingerprint], async (_value, _old, onCleanup) => {
  let current = true
  onCleanup(() => { current = false })
  loading.value = true
  failed.value = false
  try {
    const res = await api.rumErrorDetail(props.fingerprint, props.appName)
    if (!current) return
    issue.value = res?.fingerprint ? res : null
    failed.value = !issue.value
  } catch {
    if (current) failed.value = true
  } finally {
    if (current) loading.value = false
  }
}, { immediate: true })

async function setStatus(status: RumIssueStatus) {
  if (!issue.value) return
  saving.value = true
  saveError.value = ''
  try {
    await api.setRumErrorStatus(props.fingerprint, props.appName, status)
    issue.value = { ...issue.value, status }
  } catch {
    saveError.value = 'The status could not be changed.'
  } finally {
    saving.value = false
  }
}

function when(value: string): string {
  const ms = parseUtcTimestamp(value || '')
  return Number.isFinite(ms) ? dateFormat.format(ms) : '—'
}

/** Open the session at the moment of the error. */
function sessionLink(occurrence: RumIssueOccurrence) {
  const at = parseUtcTimestamp(occurrence.timestamp)
  return {
    name: 'rum-session',
    params: { appName: props.appName, sessionId: occurrence.session_id },
    query: Number.isFinite(at) ? { at: String(at) } : {},
  }
}
</script>

<template>
  <RumAppLayout :app-name="appName">
    <EmptyState v-if="loading" title="Loading error…" tone="loading" compact />
    <EmptyState v-else-if="failed || !issue" title="Could not load this error" description="It may have aged out of retention." tone="error" compact />

    <section v-else class="rum-section" aria-labelledby="rum-error-title">
      <header class="rum-section-head">
        <div>
          <h2 id="rum-error-title"><span class="rum-error-text">{{ issue.error_type || 'Error' }}</span></h2>
          <p class="rum-mono">{{ issue.message }}</p>
        </div>
        <div class="rum-actions">
          <span class="rum-badge" :class="{ 'rum-badge-error': issue.status === 'active', 'rum-badge-ok': issue.status === 'resolved' }">{{ issue.status }}</span>
          <template v-if="canWrite">
            <button
              v-for="action in actions.filter(a => a.status !== issue!.status)"
              :key="action.status"
              type="button"
              class="rum-btn"
              :disabled="saving"
              @click="setStatus(action.status)"
            >{{ action.label }}</button>
          </template>
          <RouterLink class="rum-btn" :to="{ name: 'rum-errors', params: { appName } }">All errors</RouterLink>
        </div>
      </header>
      <p v-if="saveError" class="rum-note rum-error-text" role="alert">{{ saveError }}</p>

      <div class="rum-tiles">
        <div class="rum-tile"><span class="rum-tile-label">Events</span><span class="rum-tile-value">{{ issue.count.toLocaleString() }}</span></div>
        <div class="rum-tile"><span class="rum-tile-label">Users</span><span class="rum-tile-value">{{ issue.users.toLocaleString() }}</span></div>
        <div class="rum-tile"><span class="rum-tile-label">Sessions</span><span class="rum-tile-value">{{ issue.sessions.toLocaleString() }}</span></div>
        <div class="rum-tile"><span class="rum-tile-label">First seen</span><span>{{ when(issue.first_seen) }}</span></div>
        <div class="rum-tile"><span class="rum-tile-label">Last seen</span><span>{{ when(issue.last_seen) }}</span></div>
        <div class="rum-tile"><span class="rum-tile-label">Versions</span><span class="rum-mono">{{ (issue.app_versions ?? []).join(', ') || '—' }}</span></div>
      </div>

      <div class="rum-panel">
        <div class="rum-panel-head">
          <div>
            <h3 class="rum-panel-title">Stack trace</h3>
            <p class="rum-panel-sub">
              <template v-if="issue.symbolicated_stack?.length">Source-mapped with the uploaded map for this release.</template>
              <template v-else>As captured in the browser. Upload source maps for this release to see original files and lines.</template>
            </p>
          </div>
        </div>
        <RumStackTrace :type="issue.error_type" :message="issue.message" :stack="issue.sample_stack" :frames="issue.symbolicated_stack" />
      </div>

      <div class="rum-panel">
        <div class="rum-panel-head">
          <div>
            <h3 class="rum-panel-title">Latest occurrences</h3>
            <p class="rum-panel-sub">Open a session to watch what happened just before the error.</p>
          </div>
        </div>
        <DataTable class="rum-list" bare>
          <thead>
            <tr>
              <th scope="col">Time</th>
              <th scope="col">Page</th>
              <th scope="col">User</th>
              <th scope="col">Session</th>
              <th scope="col">Trace</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="occurrence in issue.occurrences" :key="occurrence.session_id + occurrence.timestamp">
              <td>{{ when(occurrence.timestamp) }}</td>
              <td class="rum-mono rum-ellipsis" :title="occurrence.page_path">{{ occurrence.page_path || '—' }}</td>
              <td>{{ occurrence.user_id || 'Anonymous' }}</td>
              <td>
                <RouterLink :to="sessionLink(occurrence)">{{ occurrence.has_replay ? 'Watch replay' : 'Open session' }}</RouterLink>
              </td>
              <td>
                <RouterLink v-if="occurrence.trace_id" :to="{ name: 'trace', params: { traceId: occurrence.trace_id } }">View trace</RouterLink>
                <span v-else class="rum-muted">—</span>
              </td>
            </tr>
          </tbody>
        </DataTable>
        <EmptyState v-if="!issue.occurrences?.length" title="No occurrences in retention" compact />
      </div>
    </section>
  </RumAppLayout>
</template>

<style src="../styles/views/RumPages.css"></style>
