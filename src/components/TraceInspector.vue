<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { RushEvent, SpanNode, TraceResponse } from '../types'
import { readFields, rowSpan, statusText, type indexTrace, type TraceEvent, type TraceTab } from '../lib/traceInspector'
import { formatSpanDuration as duration, isSpanError, parseTraceTimestamp, serviceColor, spanOperation } from '../lib/traceWaterfall'
import { relatedProfileLocation } from '../lib/profiles'
import TraceWaterfall from './TraceWaterfall.vue'
import TraceServiceMetrics from './TraceServiceMetrics.vue'

const props = defineProps<{
  trace: TraceResponse | null
  traceId: string
  index: ReturnType<typeof indexTrace>
  page?: boolean
  error?: string | null
  row: RushEvent | null
  activeSpanId: string
  originalId: string
  events: TraceEvent[]
  loading: boolean
  copiedKey: string | null
}>()
const tab = defineModel<TraceTab>('tab', { required: true })
const emit = defineEmits<{
  select: [id: string]
  copy: [text: string, key: string]
  filter: [field: string, value: string]
  close: []
  retry: []
}>()
const search = ref('')
const spanOnly = ref(false)
const selected = computed(() => props.index.byId.get(props.activeSpanId) ?? (props.row && rowSpan(props.row)))
const traceHasOriginal = computed(() => props.index.byId.has(props.originalId))
const entry = computed(() => props.index.entry ?? selected.value)
const parentId = computed(() => selected.value?.parent_span_id === '0000000000000000' ? '' : selected.value?.parent_span_id)
const original = computed(() => selected.value?.span_id === props.originalId)
const profile = computed(() => {
  const s = selected.value
  return s && relatedProfileLocation(s.service_name, s.timestamp, s.duration_ns)
})
const fields = computed(() => {
  const data = original.value ? readFields(props.row?.attributes) : {}
  return { ...data, ...selected.value?.attributes }
})
const attributes = computed(() => Object.entries(fields.value).map(([key, value]) => ({
  key, text: typeof value === 'string' ? value : JSON.stringify(value) ?? '',
  filterable: value != null && typeof value !== 'object' && !/[\s=!<>"']/.test(key),
})))
const matches = computed(() => {
  const q = search.value.trim().toLowerCase()
  return attributes.value.filter(a => !q || a.key.toLowerCase().includes(q) || a.text.toLowerCase().includes(q))
})
const highlights = computed(() => attributes.value.filter(a =>
  !/^(http\.|url\.|telemetry\.|host\.|service\.|user_agent\.|name$)/.test(a.key) && a.text,
).slice(0, 5))
const eventsHere = computed(() => props.events.filter(e => e.id === props.activeSpanId))
const eventLimit = ref(100)
const shownEvents = computed(() => spanOnly.value ? eventsHere.value : props.events)
watch([spanOnly, () => props.activeSpanId], () => { eventLimit.value = 100 })
const featured = computed(() => eventsHere.value.find(e => /^(error|fatal|critical)$/.test(e.level))
  ?? eventsHere.value.find(e => /^warn/.test(e.level)) ?? eventsHere.value[0])
const longestChild = computed(() => selected.value?.children?.reduce<SpanNode | null>(
  (max, child) => !max || child.duration_ns > max.duration_ns ? child : max, null,
))
const startOffset = computed(() => {
  if (!selected.value || !entry.value) return 0
  return (parseTraceTimestamp(selected.value.timestamp) - parseTraceTimestamp(entry.value.timestamp)) * 1000
})
const tabs = computed(() => [
  { id: 'overview', label: 'Span details', icon: 'M3 4h18v16H3zM3 10h18M10 10v10' },
  { id: 'attributes', label: 'Attributes', count: attributes.value.length, icon: 'M3 4h9l9 9-8 8-10-10zM8 8h.1' },
  { id: 'events', label: 'Events', count: props.events.length, icon: 'M4 5h16M4 12h16M4 19h10' },
  { id: 'metrics', label: 'Metrics', icon: 'M2 12h5l3-8 4 16 3-8h5' },
  { id: 'context', label: 'Context', icon: 'M9 6h6M6 9v6m3 3h6M3 3h6v6H3zM15 3h6v6h-6zM15 15h6v6h-6z' },
] as const)
watch(() => props.activeSpanId, () => { search.value = '' })
watch(tab, value => { if (value !== 'events') spanOnly.value = false })

function localTime(us: number, date = false) {
  if (!us) return 'Time unavailable'
  const d = new Date(us / 1000)
  const clock = d.toLocaleTimeString('en-US', { hourCycle: 'h23', fractionalSecondDigits: 3, hour: '2-digit', minute: '2-digit', second: '2-digit' })
  return date ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) + ' · ' + clock : clock
}
function traceShare(ns: number) {
  const total = props.trace?.duration_ns
  if (!total || ns >= total || ns <= 0) return ''
  const percent = 100 * ns / total
  return ' · ' + (percent < .1 ? '<0.1' : +percent.toFixed(1)) + '% of trace'
}
function showSpan(id: string) {
  emit('select', id)
  tab.value = 'overview'
}
</script>

<template>
  <div class="trace-inspector inspector-layout" :class="{ 'full-page': page }">
    <header>
      <router-link v-if="page" class="back" :to="{ name: 'explore', query: { mode: 'traces' } }">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12H4m7-7-7 7 7 7"/></svg> Explore
      </router-link>
      <div class="identity">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5h12M7 12h14M7 19h7M3 5v14h1m-1-7h1"/></svg>
        Trace
        <button v-if="traceId" class="copy-id" :title="traceId" aria-label="Copy trace ID" @click="emit('copy', traceId, 'trace-id')">
          <code>{{ copiedKey === 'trace-id' ? 'Copied' : traceId }}</code>
          <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 5V4a1 1 0 0 0-1-1H5a2 2 0 0 0-2 2v10a1 1 0 0 0 1 1h1"/></svg>
        </button>
      </div>
      <slot v-if="page" name="actions" />
      <router-link v-else-if="traceId" class="full" :to="{
        name: 'trace', params: { traceId },
        query: { span: activeSpanId && activeSpanId !== index.entry?.span_id ? activeSpanId : undefined },
      }">
        Full trace <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 19 19 5M7 5h12v12"/></svg>
      </router-link>
      <button v-if="!page" class="close" title="Close (Esc)" aria-label="Close span details" @click="emit('close')">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
      </button>
    </header>

    <section v-if="entry" class="summary">
      <div class="heading">
        <component :is="page ? 'h1' : 'h2'" class="operation"><span v-if="entry.http_method">{{ entry.http_method }}</span>{{ entry.http_method ? entry.http_path : spanOperation(entry) }}</component>
        <span v-if="entry.http_status_code || isSpanError(entry)" class="status" :class="{ failed: isSpanError(entry) }">
          <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.4"/><path :d="isSpanError(entry) ? 'M8 5v3.5m0 2.5h.01' : 'm5 8 2 2 4-4'"/></svg>
          {{ statusText(entry) }}
        </span>
      </div>
      <div class="facts">
        <span class="service"><i :style="{ background: serviceColor(entry.service_name, trace?.services) }"></i>{{ entry.service_name }}</span>
        <strong>{{ duration(trace?.duration_ns ?? entry.duration_ns) }}</strong>
        <template v-if="trace?.spans?.length">
          <span>{{ trace.span_count.toLocaleString() }} {{ trace.span_count === 1 ? 'span' : 'spans' }}</span>
          <span :title="trace.services.join(', ')">{{ trace.services.length }} {{ trace.services.length === 1 ? 'service' : 'services' }}</span>
        </template>
        <time :title="entry.timestamp">{{ localTime(parseTraceTimestamp(entry.timestamp), true) }}</time>
      </div>
    </section>

    <section class="waterfall">
      <p v-if="trace?.truncated" role="status" class="empty">Partial trace. Only the first {{ trace.span_count.toLocaleString() }} spans are available.</p>
      <p v-if="!row && trace && originalId && !traceHasOriginal" role="status" class="empty">The requested span is missing from this trace.</p>
      <TraceWaterfall v-if="trace?.spans?.length" :trace="trace" inspector :page="page" :active-span-id="activeSpanId" @select="emit('select', $event)" />
      <p v-else-if="loading" class="empty" role="status">Loading waterfall…</p>
      <p v-else class="empty" role="status">
        {{ error || (traceId ? 'The trace waterfall is unavailable.' : 'This span has no trace ID.') }}
        <button v-if="traceId" @click="emit('retry')">Retry</button>
      </p>
    </section>

    <template v-if="selected">
      <nav aria-label="Trace views">
        <button v-for="item in tabs" :key="item.id" :aria-pressed="tab === item.id" @click="tab = item.id">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="item.icon"/></svg>
          {{ item.label }} <span v-if="'count' in item">{{ item.count }}</span>
        </button>
      </nav>
      <div v-if="tab !== 'context' || $slots.context" class="body">
        <div class="selection">
          <i :style="{ background: serviceColor(selected.service_name, trace?.services) }"></i>
          <strong>{{ selected.service_name }}</strong>
          <span class="slash">/</span>
          <code>{{ spanOperation(selected) }}</code>
          <span v-if="!parentId" class="root">Root span</span>
          <span v-if="selected.span_id !== entry?.span_id && isSpanError(selected)" class="failed">{{ statusText(selected) }}</span>
          <button v-if="!original && originalId && (row || traceHasOriginal)" class="return" @click="showSpan(originalId)">Back to original</button>
        </div>

        <template v-if="tab === 'overview'">
          <div v-if="featured" class="evidence">
            <div class="event-meta">
              <span class="level" :data-level="featured.level">{{ featured.level || 'Event' }}</span>
              <time>{{ localTime(featured.timeUs) }}</time>
              <button @click="tab = 'events'; spanOnly = true">View {{ eventsHere.length === 1 ? 'event' : 'span events' }} →</button>
            </div>
            <code>{{ featured.message }}</code>
          </div>

          <div class="columns">
            <section>
              <h3>Span information</h3>
              <dl>
                <div><dt>Span ID</dt><dd>
                  <button class="copy-id" title="Copy span ID" aria-label="Copy span ID" @click="emit('copy', selected.span_id, 'span-id')">
                    <code>{{ copiedKey === 'span-id' ? 'Copied' : selected.span_id }}</code>
                    <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 5V4a1 1 0 0 0-1-1H5a2 2 0 0 0-2 2v10a1 1 0 0 0 1 1h1"/></svg>
                  </button>
                </dd></div>
                <div v-if="parentId"><dt>Parent ID</dt><dd>
                  <button v-if="index.byId.has(parentId)" class="jump" title="Select parent span" @click="showSpan(parentId)"><code>{{ parentId }}</code> ↗</button>
                  <code v-else>{{ parentId }}</code>
                </dd></div>
                <div v-if="selected.http_status_code || selected.status"><dt>Status</dt><dd>
                  {{ selected.http_status_code || isSpanError(selected) ? statusText(selected) : selected.status.replace('STATUS_CODE_', '') }}
                </dd></div>
                <div v-if="selected.kind"><dt>Span kind</dt><dd>{{ selected.kind }}</dd></div>
                <div><dt>Started</dt><dd :title="selected.timestamp">{{ localTime(parseTraceTimestamp(selected.timestamp)) }}<span v-if="startOffset > 0"> (+{{ duration(startOffset) }})</span></dd></div>
                <div><dt>Duration</dt><dd>{{ duration(selected.duration_ns) }}<span>{{ traceShare(selected.duration_ns) }}</span></dd></div>
                <div v-if="longestChild"><dt>Longest child</dt><dd><button class="jump" @click="showSpan(longestChild.span_id)">{{ spanOperation(longestChild) }} ↗</button> {{ duration(longestChild.duration_ns) }}<span>{{ traceShare(longestChild.duration_ns) }}</span></dd></div>
                <div v-if="selected.service_version || (original && row?.service_version)"><dt>Version</dt><dd>{{ selected.service_version || row?.service_version }}</dd></div>
                <div v-if="original && row?.host_name"><dt>Host</dt><dd>{{ row.host_name }}</dd></div>
                <div v-if="original && row?.environment"><dt>Environment</dt><dd>{{ row.environment }}</dd></div>
              </dl>
            </section>
            <section v-if="highlights.length">
              <h3>Key attributes <button @click="tab = 'attributes'">View all →</button></h3>
              <dl>
                <div v-for="a in highlights" :key="a.key">
                  <dt>{{ a.key }}</dt>
                  <dd><code>{{ a.text }}</code></dd>
                </div>
              </dl>
            </section>
          </div>
          <router-link v-if="profile" class="profile" :to="profile" title="Service-wide CPU samples around this span">Related CPU profile ↗</router-link>
        </template>

        <template v-else-if="tab === 'attributes'">
          <input v-if="attributes.length" v-model="search" class="filter" type="search" aria-label="Search span attributes" placeholder="Search keys and values">
          <p v-if="!matches.length" class="empty" role="status">{{ attributes.length ? 'No matching attributes.' : 'No attributes recorded for this span.' }}</p>
          <div v-for="a in matches" :key="a.key" class="field">
            <span>{{ a.key }}</span><code>{{ a.text || '""' }}</code>
            <div class="actions">
              <button v-if="a.filterable" :aria-label="'Filter by ' + a.key" :title="'Filter by ' + a.key" @click="emit('filter', 'attributes.' + a.key, a.text)">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 4h18l-7 8v6l-4 2v-8z"/></svg>
              </button>
              <button :aria-label="'Copy ' + a.key" :title="'Copy ' + a.key" @click="emit('copy', a.text, 'attr:' + a.key)">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path v-if="copiedKey === 'attr:' + a.key" d="m5 12 4 4 10-10"/><template v-else><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 5V4a1 1 0 0 0-1-1H5a2 2 0 0 0-2 2v10a1 1 0 0 0 1 1h1"/></template></svg>
              </button>
            </div>
          </div>
        </template>

        <template v-else-if="tab === 'events'">
          <label v-if="events.length"><input v-model="spanOnly" type="checkbox"> Selected span only ({{ eventsHere.length }})</label>
          <p v-if="!shownEvents.length" class="empty">No events recorded for this {{ spanOnly ? 'span' : 'trace' }}.</p>
          <article v-for="(event, index) in shownEvents.slice(0, eventLimit)" :key="event.id + event.timeUs + index">
            <div class="event-meta">
              <span class="level" :data-level="event.level">{{ event.level || 'Event' }}</span>
              <time>{{ localTime(event.timeUs) }}</time>
              <button @click="showSpan(event.id)">{{ event.service }} · {{ event.operation }} ↗</button>
            </div>
            <code>{{ event.message }}</code>
            <details v-if="Object.keys(event.fields).length">
              <summary>Event attributes</summary><pre>{{ JSON.stringify(event.fields, null, 2) }}</pre>
            </details>
          </article>
          <button v-if="shownEvents.length > eventLimit" class="jump" @click="eventLimit += 100">Show more events</button>
        </template>
        <slot v-else-if="tab === 'context'" name="context" :span="selected" />
        <TraceServiceMetrics v-else-if="tab === 'metrics'" :service="selected.service_name" :time="parseTraceTimestamp(selected.timestamp) / 1000" />
      </div>
    </template>
  </div>
</template>

<style scoped src="../styles/components/InspectorLayout.css"></style>
<style scoped src="../styles/components/TraceInspector.css"></style>
