<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { useApi } from '../composables/useApi'
import { useFeatures } from '../composables/useFeatures'
import { useAuth } from '../composables/useAuth'
import { conditionTone, detailLocation, investigate, readiness, shortRevision, type GitOpsDetail } from '../lib/gitOps'
import type { FluxSource } from '../types'
import GitOpsStatus from './GitOpsStatus.vue'
import EmptyState from './EmptyState.vue'
import DataTable from './DataTable.vue'

const props = defineProps<{ name: string; kind?: string; source?: FluxSource; index?: number; total?: number }>()
const emit = defineEmits<{ close: []; navigate: [index: number] }>()
const { features } = useFeatures()
const { isGuest } = useAuth()
const api = useApi()
const panel = ref<HTMLElement>()
const detail = ref<GitOpsDetail>()
const error = ref('')
const tab = ref('Overview')
const page = computed(() => props.index === undefined)
const app = computed(() => detail.value && 'project' in detail.value ? detail.value : undefined)
const workload = computed(() => detail.value && 'ready_reason' in detail.value ? detail.value : undefined)
const flux = computed(() => props.source ?? workload.value)
const synced = computed(() => app.value?.last_synced_at || flux.value?.last_reconciled_at)
const revision = computed(() => app.value?.sync_revision || workload.value?.last_applied_revision || props.source?.revision)
const sources = computed(() => app.value?.sources?.length ? app.value.sources : app.value ? [app.value] : [])
const investigation = computed(() => detail.value && features.value.sre_agent && !isGuest.value
  && (app.value || workload.value?.ready !== 'True') ? investigate(detail.value) : undefined)
const conditions = computed(() => (app.value?.conditions ?? workload.value?.conditions ?? []).map(c => ({
  type: c.type,
  message: c.message,
  status: 'status' in c ? c.status : '',
  reason: 'reason' in c ? c.reason : '',
  time: c.last_transition_time || ('lastTransitionTime' in c ? c.lastTransitionTime : ''),
})))
const tabs = computed(() => [
  { title: 'Overview', icon: 'M3 4h18v16H3zM3 10h18M10 10v10' },
  { title: 'Conditions', count: conditions.value.length, icon: 'M2 12h5l3-8 4 16 3-8h5' },
  { title: 'Resources', count: app.value?.unhealthy_resources?.length ?? 0, icon: 'm12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5' },
  { title: 'History', count: app.value?.history?.length ?? 0, icon: 'M3 4v6h6M3 10a9 9 0 1 1 2 8M12 7v5l3 2' },
  { title: 'Raw', icon: 'm7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16' },
].filter(t => t.count !== 0))

const copied = ref('')
const copyFailed = ref(false)
let timer: ReturnType<typeof setTimeout>
async function copy(value: string) {
  try {
    await navigator.clipboard.writeText(value)
    copied.value = value
    copyFailed.value = false
    clearTimeout(timer)
    timer = setTimeout(() => { copied.value = '' }, 1500)
  } catch { copyFailed.value = true }
}
onUnmounted(() => clearTimeout(timer))

function timestamp(value: string) {
  if (!value || !Number.isFinite(Date.parse(value))) return value || '—'
  return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' })
}

function showResources() {
  tab.value = 'Resources'
  panel.value?.querySelector<HTMLButtonElement>('nav [data-tab="Resources"]')?.focus()
}

const retry = ref(0)
watch([() => props.name, () => props.kind, () => props.source, retry], async (_, previous, onCleanup) => {
  let stale = false
  onCleanup(() => { stale = true })
  tab.value = 'Overview'
  detail.value = props.source
  error.value = copied.value = ''
  copyFailed.value = false
  if (!page.value && previous.length) {
    panel.value?.scrollTo(0, 0)
    panel.value?.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true })
  }
  if (props.source) return
  try {
    const result = props.kind ? await api.getFluxResource(props.kind, props.name) : await api.getArgoApp(props.name)
    if (!stale) detail.value = result
  } catch (e) {
    if (!stale) error.value = e instanceof Error ? e.message : 'Check your access and try again.'
  }
}, { immediate: true })
</script>

<template>
  <div ref="panel" class="inspector-layout gitops-inspector" :class="page ? 'full-page' : 'drawer'" tabindex="-1">
    <header>
      <RouterLink v-if="page" class="back" :to="kind ? '/integrations/fluxcd/workloads' : '/integrations/argocd/applications'">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12H4m7-7-7 7 7 7"/></svg>{{ kind ? 'Workloads' : 'Applications' }}
      </RouterLink>
      <div class="identity">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="5" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="6" cy="19" r="2.5"/><path d="M6 8v8m12-7c0 6-12 2-12 7"/></svg>
        {{ kind ? 'FluxCD' : 'ArgoCD' }}
        <span class="kind">{{ kind || 'Application' }}</span>
      </div>
      <RouterLink v-if="investigation" class="full investigate" :to="investigation">Investigate</RouterLink>
      <RouterLink v-if="!page && !source" class="full" :to="detailLocation(name, kind)" aria-label="Open full page" title="Open full page">
        <span>Full page</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 19 19 5M7 5h12v12"/></svg>
      </RouterLink>
      <div v-if="index !== undefined && total && total > 1" class="step" role="group" aria-label="Browse resources">
        <button :disabled="index === 0" title="Previous resource (K)" aria-label="Previous resource" @click="emit('navigate', index - 1)">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 15 6-6 6 6"/></svg>
        </button>
        <button :disabled="index === total - 1" title="Next resource (J)" aria-label="Next resource" @click="emit('navigate', index + 1)">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
        </button>
      </div>
      <button v-if="!page" class="close" title="Close (Esc)" aria-label="Close details" @click="emit('close')">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
      </button>
    </header>

    <div v-if="!detail" class="body">
      <EmptyState v-if="error" compact tone="error" icon="!" :title="'Couldn’t load ' + name" :description="error">
        <template #action><button class="link" @click="retry++">Retry</button></template>
      </EmptyState>
      <EmptyState v-else compact tone="loading" :title="'Loading ' + name + '…'" />
    </div>
    <template v-else>
      <section class="summary">
        <div class="heading">
          <component :is="page ? 'h1' : 'h2'" class="operation">{{ name }}</component>
          <button class="copy" :aria-label="copied === name ? 'Copied name' : 'Copy name'" title="Copy name" @click="copy(name)">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path v-if="copied === name" d="m5 12 4 4L19 6"/><g v-else><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 5V4a1 1 0 0 0-1-1H5a2 2 0 0 0-2 2v10a1 1 0 0 0 1 1h1"/></g></svg>
          </button>
          <div class="badges">
            <template v-if="app"><GitOpsStatus :status="app.health_status"/><GitOpsStatus :status="app.sync_status"/></template>
            <template v-else-if="flux">
              <GitOpsStatus :status="readiness(flux.ready)"/>
              <GitOpsStatus v-if="flux.suspended" status="Suspended"/>
              <GitOpsStatus v-else-if="workload?.reconciling" status="Reconciling"/>
            </template>
          </div>
        </div>
        <div class="facts">
          <span v-if="app?.project">Project <b>{{ app.project }}</b></span>
          <span v-if="app?.dest_namespace || flux?.namespace">Namespace <b>{{ app?.dest_namespace || flux?.namespace }}</b></span>
          <time v-if="synced" :datetime="synced">{{ app ? 'Last sync' : 'Last reconciled' }} · {{ timestamp(synced) }}</time>
        </div>
        <p v-if="copyFailed" role="alert">Couldn’t copy to the clipboard.</p>
      </section>

      <nav aria-label="Resource views">
        <button v-for="item in tabs" :key="item.title" :data-tab="item.title" :aria-pressed="tab === item.title" @click="tab = item.title">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="item.icon"/></svg>
          {{ item.title }} <span v-if="item.count">{{ item.count }}</span>
        </button>
      </nav>

      <div class="body">
        <template v-if="tab === 'Overview'">
          <div v-if="app?.health_message || flux?.message || workload?.ready_reason || app?.operation_message || app?.unhealthy_resources?.length || conditions.length" class="message">
            <h3>{{ workload?.ready_reason || (app ? 'Application status' : 'Controller message') }}</h3>
            <p v-if="app?.health_message || flux?.message">{{ app?.health_message || flux?.message }}</p>
            <p v-if="app?.operation_message && app.operation_message !== app.health_message"><b v-if="app.operation_phase">{{ app.operation_phase }} · </b>{{ app.operation_message }}</p>
            <p v-if="!app?.health_message && !app?.operation_message && !flux?.message && conditions[0]">{{ conditions[0].message }}</p>
            <button v-if="app?.unhealthy_resources?.length" class="link" @click="showResources">
              Review {{ app.unhealthy_resources.length }} unhealthy {{ app.unhealthy_resources.length === 1 ? 'resource' : 'resources' }} →
            </button>
          </div>
          <div class="columns">
            <section>
              <h3>{{ sources.length > 1 ? 'Sources' : 'Source' }}</h3>
              <template v-if="app">
                <dl v-for="(src, i) in sources" :key="i">
                  <div v-if="src.repo"><dt>Repository</dt><dd><code>{{ src.repo }}</code></dd></div>
                  <div v-if="src.path"><dt>Path</dt><dd><code>{{ src.path }}</code></dd></div>
                  <div v-if="src.chart"><dt>Chart</dt><dd>{{ src.chart }}</dd></div>
                  <div><dt>Target revision</dt><dd><code>{{ src.target_revision || 'HEAD' }}</code></dd></div>
                  <div v-if="'ref' in src && src.ref"><dt>Ref</dt><dd><code>{{ src.ref }}</code></dd></div>
                </dl>
              </template>
              <dl v-else-if="workload">
                <div><dt>Reference</dt><dd><code>{{ workload.source || '—' }}</code></dd></div>
                <div v-if="workload.path"><dt>Path</dt><dd><code>{{ workload.path }}</code></dd></div>
                <div v-if="workload.chart"><dt>Chart</dt><dd>{{ workload.chart }} {{ workload.chart_version }}</dd></div>
                <div v-if="workload.interval"><dt>Interval</dt><dd>{{ workload.interval }}</dd></div>
                <div v-if="workload.depends_on?.length"><dt>Depends on</dt><dd><code v-for="dependency in workload.depends_on" :key="dependency">{{ dependency }}</code></dd></div>
              </dl>
              <dl v-else-if="source">
                <div><dt>Kind</dt><dd>{{ source.kind }}</dd></div>
                <div><dt>URL</dt><dd><code>{{ source.url || '—' }}</code></dd></div>
              </dl>
            </section>
            <section>
              <h3>{{ app ? 'Deployment' : source ? 'Artifact' : 'Revisions' }}</h3>
              <dl>
                <div v-if="app?.dest_server"><dt>Cluster</dt><dd><code>{{ app.dest_server }}</code></dd></div>
                <div v-if="app?.operation_phase"><dt>Last operation</dt><dd>{{ app.operation_phase }}</dd></div>
                <div>
                  <dt>{{ app ? 'Sync revision' : source ? 'Revision' : 'Last applied' }}</dt>
                  <dd>
                    <button v-if="revision" class="revision" title="Copy revision" aria-label="Copy revision" @click="copy(revision)">
                      <code>{{ revision }}</code><span>{{ copied === revision ? 'Copied' : 'Copy' }}</span>
                    </button>
                    <template v-else>—</template>
                  </dd>
                </div>
                <div v-if="workload?.last_attempted_revision && workload.last_attempted_revision !== revision">
                  <dt>Last attempted</dt><dd><code>{{ workload.last_attempted_revision }}</code></dd>
                </div>
              </dl>
            </section>
          </div>
          <section v-if="app?.images?.length" class="images">
            <h3>Container images</h3>
            <code v-for="image in app.images" :key="image">{{ image }}</code>
          </section>
        </template>
        <template v-else-if="tab === 'Conditions'">
          <section v-for="(condition, i) in conditions" :key="i" class="condition">
            <div>
              <GitOpsStatus :status="condition.type + (condition.status ? ' = ' + condition.status : '')" :tone="conditionTone(condition.type, condition.status)"/>
              <b v-if="condition.reason">{{ condition.reason }}</b>
              <time v-if="condition.time" :datetime="condition.time">{{ timestamp(condition.time) }}</time>
            </div>
            <p>{{ condition.message }}</p>
          </section>
        </template>
        <section v-else-if="tab === 'Resources' && app">
          <h3>Unhealthy resources</h3>
          <DataTable bare>
            <thead><tr><th>Resource</th><th>Health</th><th>Sync</th></tr></thead>
            <tbody>
              <tr v-for="(resource, i) in app.unhealthy_resources" :key="i">
                <td><b>{{ resource.name }}</b><code>{{ resource.kind }} · {{ resource.namespace || 'Cluster' }}</code>
                  <p v-if="resource.health?.message || resource.health_message">{{ resource.health?.message || resource.health_message }}</p>
                </td>
                <td><GitOpsStatus :status="resource.health?.status || resource.health_status || 'Unknown'"/></td>
                <td><GitOpsStatus :status="resource.status || resource.sync_status || 'Unknown'"/></td>
              </tr>
            </tbody>
          </DataTable>
        </section>
        <section v-else-if="tab === 'History' && app">
          <h3>Sync history</h3>
          <ol>
            <li v-for="(entry, i) in app.history" :key="i">
              <time :datetime="entry.deployed_at">{{ timestamp(entry.deployed_at) }}</time>
              <button v-if="entry.revision" class="revision" :title="entry.revision" @click="copy(entry.revision)">
                <code>{{ shortRevision(entry.revision) }}</code><span>{{ copied === entry.revision ? 'Copied' : 'Copy' }}</span>
              </button>
              <code>{{ entry.source_repo }} {{ entry.source_path }}</code>
            </li>
          </ol>
        </section>
        <section v-else-if="tab === 'Raw'">
          <h3>API response <button class="link" @click="copy(JSON.stringify(detail, null, 2))">{{ copied.startsWith('{') ? 'Copied' : 'Copy JSON' }}</button></h3>
          <pre>{{ JSON.stringify(detail, null, 2) }}</pre>
        </section>
      </div>
    </template>
  </div>
</template>

<style scoped src="../styles/components/InspectorLayout.css"></style>
<style scoped src="../styles/components/GitOpsInspector.css"></style>
