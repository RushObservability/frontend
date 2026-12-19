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
import type { RumIssue, RumIssueStatus } from '../types'
import { sparklinePath } from '../lib/chart'
import { parseUtcTimestamp } from '../lib/utcTimestamp'

const props = defineProps<{ appName: string }>()
const route = useRoute()
const router = useRouter()
const api = useApi()
const { activeTenant } = useTenant()
const { minutes, timeRange } = useRumTimeRange()

const STATUSES: Array<RumIssueStatus | 'all'> = ['active', 'resolved', 'ignored', 'all']
const statusLabels = { active: 'Active', resolved: 'Resolved', ignored: 'Ignored', all: 'All' }
const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

const status = computed(() => {
  const value = route.query.status
  return STATUSES.includes(value as RumIssueStatus) ? value as RumIssueStatus | 'all' : 'active'
})
const issues = ref<RumIssue[]>([])
const loading = ref(false)
const failed = ref(false)

function setStatus(value: RumIssueStatus | 'all') {
  void router.replace({ query: { ...route.query, status: value === 'active' ? undefined : value } })
}

watch([() => props.appName, activeTenant, status, timeRange], async (_value, _old, onCleanup) => {
  let current = true
  onCleanup(() => { current = false })
  loading.value = true
  failed.value = false
  try {
    const res = await api.rumErrors({
      app_name: props.appName,
      time_range: timeRange.value,
      filters: [{ field: 'AppName', op: '=', value: props.appName }],
      status: status.value,
      limit: 100,
    })
    if (current) issues.value = res.errors
  } catch {
    if (current) failed.value = true
  } finally {
    if (current) loading.value = false
  }
}, { immediate: true })

function when(value: string): string {
  const ms = parseUtcTimestamp(value || '')
  return Number.isFinite(ms) ? dateFormat.format(ms) : '—'
}

function versions(issue: RumIssue): string {
  const list = issue.app_versions ?? []
  return list.length > 2 ? `${list.slice(0, 2).join(', ')} +${list.length - 2}` : list.join(', ') || '—'
}

function openIssue(issue: RumIssue) {
  void router.push({ name: 'rum-error', params: { appName: props.appName, fingerprint: issue.fingerprint } })
}
</script>

<template>
  <RumAppLayout :app-name="appName">
    <template #controls>
      <TimePicker v-model="minutes" />
    </template>

    <section class="rum-section" aria-labelledby="rum-errors-title">
      <header class="rum-section-head">
        <div>
          <h2 id="rum-errors-title">Errors</h2>
          <p>Browser errors grouped by type and top stack frames. Resolved issues reopen when they happen again.</p>
        </div>
        <div class="rum-segmented" role="group" aria-label="Issue status">
          <button v-for="value in STATUSES" :key="value" type="button" :aria-pressed="status === value" @click="setStatus(value)">{{ statusLabels[value] }}</button>
        </div>
      </header>

      <div class="rum-panel">
        <EmptyState v-if="failed" title="Could not load errors" tone="error" compact />
        <DataTable v-else class="rum-list" bare>
          <thead>
            <tr>
              <th scope="col">Issue</th>
              <th scope="col">Trend</th>
              <th scope="col" class="rum-num">Events</th>
              <th scope="col" class="rum-num">Users</th>
              <th scope="col" class="rum-num">Sessions</th>
              <th scope="col">First seen</th>
              <th scope="col">Last seen</th>
              <th scope="col">Versions</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody :aria-busy="loading">
            <tr v-for="issue in issues" :key="issue.fingerprint" class="rum-row-link" @click="openIssue(issue)">
              <td class="rum-ellipsis">
                <RouterLink :to="{ name: 'rum-error', params: { appName, fingerprint: issue.fingerprint } }" :title="issue.message" @click.stop>
                  <strong class="rum-error-text">{{ issue.error_type || 'Error' }}</strong> <span class="rum-mono">{{ issue.message }}</span>
                </RouterLink>
              </td>
              <td>
                <svg class="rum-spark" viewBox="0 0 96 24" preserveAspectRatio="none" aria-hidden="true">
                  <path :d="sparklinePath((issue.buckets ?? []).map(b => b.count), 96, 24)" fill="none" stroke="currentColor" stroke-width="1.5" />
                </svg>
              </td>
              <td class="rum-num">{{ issue.count.toLocaleString() }}</td>
              <td class="rum-num">{{ issue.users.toLocaleString() }}</td>
              <td class="rum-num">{{ issue.sessions.toLocaleString() }}</td>
              <td>{{ when(issue.first_seen) }}</td>
              <td>{{ when(issue.last_seen) }}</td>
              <td class="rum-mono">{{ versions(issue) }}</td>
              <td><span class="rum-badge" :class="{ 'rum-badge-error': issue.status === 'active', 'rum-badge-ok': issue.status === 'resolved' }">{{ issue.status }}</span></td>
            </tr>
          </tbody>
        </DataTable>
        <EmptyState
          v-if="!failed && !loading && !issues.length"
          :title="status === 'active' ? 'No active errors' : 'No errors with this status'"
          description="Errors appear when the SDK runs with trackErrors, or when the app calls captureException."
          compact
        />
      </div>
    </section>
  </RumAppLayout>
</template>

<style scoped src="../styles/views/RumPages.css"></style>
