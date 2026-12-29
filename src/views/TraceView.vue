<script setup lang="ts">
import { useAuth } from '../composables/useAuth'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import TraceInspector from '../components/TraceInspector.vue'
import AddToNotebookButton from '../components/notebook/AddToNotebookButton.vue'
import { useApi } from '../composables/useApi'
import { useFeatures } from '../composables/useFeatures'
import { collectTraceEvents, indexTrace, type TraceTab } from '../lib/traceInspector'
import { errorSpanInsights, formatSpanDuration, isSpanError, serviceColor, spanOperation } from '../lib/traceWaterfall'
import { parseUtcTimestamp } from '../lib/utcTimestamp'
import type { NotebookCellDraft, RumTraceSession, SpanNode, TraceResponse } from '../types'

const { isGuest } = useAuth()
const props = defineProps<{ traceId: string }>()
const router = useRouter()
const route = useRoute()
const api = useApi()
const { features } = useFeatures()
const trace = shallowRef<TraceResponse | null>(null)
const index = computed(() => indexTrace(trace.value))
const events = computed(() => collectTraceEvents(index.value.spans, null))
const errors = computed(() => errorSpanInsights(index.value.spans))
const tab = ref<TraceTab>('overview')
const initialSpan = typeof route.query.span === 'string' ? route.query.span : ''
const originalId = computed(() => initialSpan || index.value.entry?.span_id || '')
const activeSpanId = computed(() => {
  const id = route.query.span
  return typeof id === 'string' && index.value.byId.has(id) ? id : index.value.entry?.span_id || ''
})

const rumSession = ref<RumTraceSession | null>(null)
const rumSessionLink = computed(() => {
  const session = rumSession.value
  if (!session?.session_id || !session.app_name) return null
  const at = parseUtcTimestamp(session.timestamp || '')
  return {
    name: 'rum-session',
    params: { appName: session.app_name, sessionId: session.session_id },
    query: Number.isFinite(at) ? { at: String(at) } : {},
  }
})

async function loadTrace() {
  try {
    trace.value = await api.getTrace(props.traceId)
  } catch {
    // The inspector renders api.error and lets the user retry.
  }
}

onMounted(() => {
  void loadTrace()
  if (!isGuest.value && features.value.rum !== false) {
    api.rumTraceSession(props.traceId).then(session => { rumSession.value = session }).catch(() => { /* most traces have no session */ })
  }
})

const copiedKey = ref<string | null>(null)
const copyFailed = ref(false)
let copyTimer: ReturnType<typeof setTimeout>
onBeforeUnmount(() => clearTimeout(copyTimer))

async function copyText(text: string, key: string) {
  try {
    await navigator.clipboard.writeText(text)
    copiedKey.value = key
    copyFailed.value = false
  } catch {
    copyFailed.value = true
  }
  clearTimeout(copyTimer)
  copyTimer = setTimeout(() => { copiedKey.value = null; copyFailed.value = false }, 1600)
}

function selectSpan(id: string) {
  copiedKey.value = null
  void router.replace({ query: { ...route.query, span: id } })
}

// Keep searches launched from historical traces pinned to when the request ran.
function traceRange() {
  let first = Infinity, last = -Infinity
  for (const span of index.value.spans) {
    const start = parseUtcTimestamp(span.timestamp)
    if (!Number.isFinite(start)) continue
    first = Math.min(first, start)
    last = Math.max(last, start + span.duration_ns / 1e6)
  }
  return {
    from: new Date((Number.isFinite(first) ? first : Date.now() - 3_600_000) - 60_000).toISOString(),
    to: new Date((Number.isFinite(last) ? last : Date.now()) + 60_000).toISOString(),
  }
}

function filterInExplore(field: string, value: string) {
  void router.push({ name: 'explore', query: { mode: 'spans', q: field + '=' + JSON.stringify(value), ...traceRange() } })
}

function notebookDraft(): NotebookCellDraft {
  const root = index.value.entry
  return {
    cell_type: 'spans',
    title: ['Trace', root?.service_name, root && spanOperation(root)].filter(Boolean).join(' ').slice(0, 120),
    query_config: { search: `trace_id=${props.traceId}` },
    ...traceRange(),
  }
}

function investigateTrace() {
  const root = index.value.entry?.service_name || 'unknown'
  const failures = index.value.spans.filter(isSpanError).length
  const ctx = [
    `Trace ID: ${props.traceId}`, `Root service: ${root}`, `Total spans: ${trace.value?.span_count}`,
    `Selected span: ${activeSpanId.value}`, ...errors.value,
  ].join('\n')
  void router.push({ path: '/investigate', query: {
    q: failures ? `Investigate errors in trace ${props.traceId} — ${failures} failed spans` : `Investigate trace ${props.traceId} from ${root}`,
    ctx,
  } })
}

const services = computed(() => {
  const groups = new Map<string, { count: number; longest: SpanNode }>()
  for (const span of index.value.spans) {
    const group = groups.get(span.service_name)
    if (!group) groups.set(span.service_name, { count: 1, longest: span })
    else {
      group.count++
      if (span.duration_ns > group.longest.duration_ns) group.longest = span
    }
  }
  return groups
})
</script>

<template>
  <TraceInspector
    v-model:tab="tab"
    class="trace-view"
    page
    :trace="trace"
    :trace-id="traceId"
    :index="index"
    :row="null"
    :active-span-id="activeSpanId"
    :original-id="originalId"
    :events="events"
    :loading="api.loading.value"
    :error="api.error.value"
    :copied-key="copiedKey"
    @select="selectSpan"
    @copy="copyText"
    @filter="filterInExplore"
    @retry="loadTrace"
  >
    <template #actions>
      <div v-if="trace" class="trace-actions">
        <RouterLink v-if="rumSessionLink" :to="rumSessionLink">{{ rumSession?.has_replay ? 'RUM session replay' : 'RUM session' }}</RouterLink>
        <AddToNotebookButton :build="notebookDraft" />
        <button v-if="features.sre_agent" @click="investigateTrace">Investigate</button>
      </div>
      <span v-if="copyFailed" class="copy-error" role="alert">Couldn’t copy to clipboard.</span>
    </template>
    <template #context="{ span }">
      <RouterLink class="health" :to="'/services/' + encodeURIComponent(span.service_name)">Open service health ↗</RouterLink>
      <section v-if="errors.length" class="errors">
        <h3>Errors in this trace</h3>
        <p v-for="line in errors" :key="line">{{ line }}</p>
      </section>
      <h3>Services in this trace</h3>
      <div v-for="[name, group] in services" :key="name" class="service-row">
        <RouterLink :to="'/services/' + encodeURIComponent(name)">
          <i :style="{ background: serviceColor(name, trace?.services) }"></i>{{ name }}
        </RouterLink>
        <span>{{ group.count }} {{ group.count === 1 ? 'span' : 'spans' }}</span>
        <button @click="selectSpan(group.longest.span_id); tab = 'overview'">
          Longest span · {{ spanOperation(group.longest) }} ↗
        </button>
        <code>{{ formatSpanDuration(group.longest.duration_ns) }}</code>
      </div>
    </template>
  </TraceInspector>
</template>

<style scoped src="../styles/views/TraceView.css"></style>
