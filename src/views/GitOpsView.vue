<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { useApi } from '../composables/useApi'
import { useFeatures } from '../composables/useFeatures'
import { useAuth } from '../composables/useAuth'
import { formatInvestigationActivity as age } from '../lib/investigationTime'
import { detailLocation, investigate, readiness, shortRevision, statusTone, type GitOpsItem } from '../lib/gitOps'
import DataTable from '../components/DataTable.vue'
import DetailDrawer from '../components/DetailDrawer.vue'
import EmptyState from '../components/EmptyState.vue'
import GitOpsInspector from '../components/GitOpsInspector.vue'
import GitOpsStatus from '../components/GitOpsStatus.vue'

const api = useApi()
const route = useRoute()
const { features } = useFeatures()
const { isGuest } = useAuth()
// App keys the integration view by path, so a change of catalog starts a fresh list.
const argo = route.params.addon === 'argocd'
const sources = route.params.page === 'sources' && !argo
const label = argo ? 'applications' : sources ? 'sources' : 'workloads'
const records = ref<GitOpsItem[]>([])
const error = ref('')
const pending = ref(true)
const search = ref('')
const status = ref('')
const secondary = ref('')
const index = ref(-1)
const updated = ref('')

async function load() {
  pending.value = true
  error.value = ''
  try {
    records.value = argo ? await api.getArgoApps() : sources ? await api.getFluxSources() : await api.getFluxResources()
    if (!filters.value.some(f => f.key === status.value)) status.value = ''
    if (!options.value.includes(secondary.value)) secondary.value = ''
    updated.value = new Date().toLocaleTimeString()
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Check the integration and try again.'
  } finally {
    pending.value = false
  }
}
onMounted(load)

const rows = computed(() => records.value.map(item => {
  const app = 'health_status' in item
  const source = 'url' in item
  const primary = app ? item.health_status || 'Unknown' : readiness(item.ready)
  const sync = app ? item.sync_status || 'Unknown' : ''
  const kind = app ? '' : item.kind
  const activity = app ? '' : item.suspended ? 'Suspended' : 'reconciling' in item && item.reconciling ? 'Reconciling' : ''
  const namespace = app ? item.dest_namespace : item.namespace
  const origin = (app ? item.repo : source ? item.url : item.source) || ''
  const revision = app ? item.sync_revision : item.revision
  return {
    key: [kind, namespace, item.name].join('/'), name: item.name, kind, namespace, origin, revision, primary, sync, activity,
    project: app ? item.project : '', time: app ? item.last_synced_at : item.last_reconciled_at,
    source: source ? item : undefined,
    match: [item.name, kind, namespace, origin, revision, app ? item.project : ''].join(' ').toLowerCase(),
    investigation: !source && (app ? primary !== 'Healthy' || sync === 'OutOfSync' : primary !== 'Ready') ? investigate(item) : undefined,
  }
}))
const filters = computed(() => {
  const counts = new Map<string, number>()
  for (const row of rows.value) {
    for (const key of [row.primary, row.activity, row.sync === 'OutOfSync' ? row.sync : '']) {
      if (key) counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  }
  const order = argo ? ['Healthy', 'Degraded', 'Missing', 'Progressing', 'OutOfSync'] : ['Ready', 'Not ready', 'Reconciling']
  return [...new Set([...order, ...counts.keys()])].filter(k => counts.has(k)).map(k => ({ key: k, count: counts.get(k) }))
})
const options = computed(() => [...new Set(rows.value.map(row => argo ? row.sync : row.kind))].sort())
const filtered = computed(() => {
  const query = search.value.trim().toLowerCase()
  return rows.value.filter(row => row.match.includes(query)
    && (!status.value || status.value === row.primary || status.value === row.activity)
    && (!secondary.value || (argo ? row.sync : row.kind) === secondary.value))
})
const selected = computed(() => filtered.value[index.value])
function toggleFilter(key: string) {
  const filter = key === 'OutOfSync' ? secondary : status
  filter.value = filter.value === key ? '' : key
}
function clearStatus() {
  status.value = ''
  if (argo) secondary.value = ''
}
function reset() {
  search.value = status.value = secondary.value = ''
}
function openRow(event: MouseEvent, i: number) {
  const row = event.currentTarget as HTMLElement
  row.querySelector<HTMLElement>('.name a, .name button')?.focus({ preventScroll: true })
  index.value = i
}
function browse(event: KeyboardEvent) {
  if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || !selected.value) return
  if (event.key === 'j' && index.value < filtered.value.length - 1) index.value++
  if (event.key === 'k' && index.value > 0) index.value--
}
</script>

<template>
  <section class="gitops-list" :aria-label="label">
    <div class="tools">
      <label class="search">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="6.5"/><path d="m15 15 6 6"/></svg>
        <input v-model="search" type="search" :aria-label="'Search ' + label" :placeholder="'Search ' + label + ', namespaces or revisions'">
      </label>
      <select v-model="secondary" :aria-label="argo ? 'Sync status' : 'Resource kind'">
        <option value="">{{ argo ? 'All sync states' : 'All kinds' }}</option>
        <option v-for="option in options" :key="option" :value="option">{{ option === 'OutOfSync' ? 'Out of sync' : option }}</option>
      </select>
      <span v-if="updated" class="updated">Updated {{ updated }}</span>
      <button class="refresh" :disabled="pending" :aria-label="'Refresh ' + label" title="Refresh" @click="load">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2 6M20 4v7h-7"/></svg>
      </button>
    </div>
    <EmptyState v-if="error" compact tone="error" icon="!" :title="'Couldn’t load ' + label" :description="error">
      <template #action><button class="action" @click="load">Retry</button></template>
    </EmptyState>
    <EmptyState v-else-if="pending && !records.length" compact tone="loading" :title="'Loading ' + label + '…'" />
    <EmptyState v-else-if="!records.length" compact :title="'No ' + label + ' found'" description="Check the controller namespace and this tenant’s access to it." />
    <div v-else class="results" :aria-busy="pending">
      <div class="states" role="group" :aria-label="argo ? 'Application health and sync' : 'Resource status'">
        <button :aria-pressed="!status && !(argo && secondary)" @click="clearStatus">All <b>{{ rows.length }}</b></button>
        <button v-for="f in filters" :key="f.key" :aria-pressed="(f.key === 'OutOfSync' ? secondary : status) === f.key" @click="toggleFilter(f.key)">
          <i :class="statusTone(f.key)"/>{{ f.key === 'OutOfSync' ? 'Out of sync' : f.key }} <b>{{ f.count }}</b>
        </button>
        <span v-if="status || search || secondary" class="matched" role="status">{{ filtered.length }} of {{ rows.length }}</span>
      </div>
      <EmptyState v-if="!filtered.length" compact :title="'No matching ' + label">
        <template #action><button class="action" @click="reset">Clear filters</button></template>
      </EmptyState>
      <DataTable v-else bare>
        <thead>
          <tr>
            <th>{{ argo ? 'Application' : sources ? 'Source' : 'Workload' }}</th>
            <th class="category">{{ argo ? 'Project' : 'Kind' }}</th>
            <th>{{ argo ? 'Health' : 'Status' }}</th>
            <th v-if="argo" class="sync">Sync</th>
            <th class="origin">{{ argo ? 'Repository' : sources ? 'URL' : 'Source' }}</th>
            <th class="time">{{ argo ? 'Last sync' : 'Last reconciled' }}</th>
            <th class="actions" aria-label="Actions"></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, i) in filtered" :key="row.key" :class="{ current: i === index }" @click="openRow($event, i)">
            <td class="name">
              <button v-if="row.source" aria-haspopup="dialog" @click.stop="index = i">{{ row.name }}</button>
              <a v-else :href="$router.resolve(detailLocation(row.name, row.kind)).href" aria-haspopup="dialog" @click.stop @click.exact.prevent="index = i">{{ row.name }}</a>
              <small v-if="row.namespace || row.kind || row.project"><span v-if="row.kind || row.project" class="context">{{ row.project || row.kind }}{{ row.namespace ? ' · ' : '' }}</span>{{ row.namespace }}</small>
            </td>
            <td class="category">{{ row.project || row.kind || '—' }}</td>
            <td class="health"><GitOpsStatus :status="row.primary"/><span v-if="row.activity" class="activity">{{ row.activity }}</span></td>
            <td v-if="argo" class="sync"><GitOpsStatus :status="row.sync"/></td>
            <td class="origin">
              <span :title="row.origin">{{ row.origin.replace(/^https?:\/\//, '').replace(/\.git$/, '') || '—' }}</span>
              <small v-if="row.revision" :title="row.revision">{{ shortRevision(row.revision) }}</small>
            </td>
            <td class="time"><time v-if="row.time" :datetime="row.time" :title="new Date(row.time).toLocaleString()">{{ age(row.time) }}</time><template v-else>—</template></td>
            <td class="actions">
              <div>
                <RouterLink v-if="row.investigation && features.sre_agent && !isGuest" class="action" :to="row.investigation" @click.stop>Investigate</RouterLink>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>
              </div>
            </td>
          </tr>
        </tbody>
      </DataTable>
    </div>
    <DetailDrawer :open="!!selected" :label="(selected?.name || '') + ' details'" @close="index = -1" @keydown="browse">
      <GitOpsInspector v-if="selected" :name="selected.name" :kind="selected.kind" :source="selected.source"
        :index="index" :total="filtered.length" @close="index = -1" @navigate="index = $event"/>
    </DetailDrawer>
  </section>
</template>

<style scoped src="../styles/views/GitOpsView.css"></style>
