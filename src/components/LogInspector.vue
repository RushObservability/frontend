<script setup lang="ts">
import { computed, ref } from 'vue'
import { inspectMessage, jsonTokens, type LogEntry } from '../lib/logMessage'

const props = defineProps<{
  entry: LogEntry
  live: boolean
  index: number
  total: number
  timestamp: string
  timeTooltip: string
  relativeTime: string
  contextOpen: boolean
  copiedKey: string | null
  loadFailed: boolean
}>()
const emit = defineEmits<{
  close: []
  navigate: [index: number]
  context: [open: boolean]
  copy: [text: string, key: string]
  filter: [field: string, value: string]
  retry: []
}>()

const raw = ref(false)
const wrap = ref(true)
const formatted = ref(false)
const search = ref('')
const collapsed = ref(new Set<string>())
const message = computed(() => inspectMessage(props.entry.message))
const tokens = computed(() => {
  const payload = message.value.payload
  return payload && formatted.value ? jsonTokens(JSON.stringify(payload.value, null, 2)) : []
})

function group(label: string, fields: Record<string, unknown>, scope?: string) {
  const rows = Object.entries(fields).map(([key, value]) => ({
    key, type: value === null ? 'null' : typeof value,
    text: typeof value === 'string' ? value : JSON.stringify(value) ?? '',
    filter: scope && key && !/[\s=!<>"']/.test(key) ? scope + '.' + key : '',
  }))
  return { label, rows }
}

const groups = computed(() => {
  const fields = { ...message.value.fields }
  const nested = []
  for (const [key, value] of Object.entries(fields)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length) {
      nested.push(group('Message · ' + key, value as Record<string, unknown>))
      delete fields[key]
    }
  }
  return [
    group('Message fields', fields),
    group('Log attributes', props.entry.event_attrs, 'log'),
    group('Resource attributes', props.entry.resource_attrs, 'resource'),
    ...nested,
  ].filter(g => g.rows.length)
})
const count = computed(() => groups.value.reduce((n, g) => n + g.rows.length, 0))
const matches = computed(() => {
  const q = search.value.trim().toLowerCase()
  if (!q) return groups.value
  return groups.value.map(({ label, rows }) => ({
    label, rows: rows.filter(r => r.key.toLowerCase().includes(q) || r.text.toLowerCase().includes(q)),
  })).filter(g => g.rows.length)
})

function toggle(label: string) {
  if (collapsed.value.has(label)) collapsed.value.delete(label)
  else collapsed.value.add(label)
}
</script>

<template>
  <div class="inspector" :class="{ compact: contextOpen }">
    <header>
      <span class="level" :title="entry.level">
        <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.25"/><path :d="/^(info|trace|debug|log|notice|$)/i.test(entry.level) ? 'M8 11V7.4M8 4.9h.01' : 'M8 4.9v3.6M8 11h.01'"/></svg>
        <span>{{ entry.level || 'log' }}</span>
      </span>
      <time :title="timeTooltip">{{ timestamp }}</time>
      <span class="ago">{{ relativeTime }}</span>
      <button class="copy-original" title="Copy the original message" aria-label="Copy message" @click="emit('copy', entry.message, 'msg')">
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 5V4a1 1 0 0 0-1-1H5a2 2 0 0 0-2 2v10a1 1 0 0 0 1 1h1"/></svg>
        <span>{{ copiedKey === 'msg' ? 'Copied' : 'Copy message' }}</span>
      </button>
      <div v-if="total > 1" class="step" role="group" aria-label="Browse logs">
        <button :disabled="index === 0" title="Previous log (K)" aria-label="Previous log" @click="emit('navigate', index - 1)">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 15 6-6 6 6"/></svg>
        </button>
        <button :disabled="index === total - 1" title="Next log (J)" aria-label="Next log" @click="emit('navigate', index + 1)">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
        </button>
      </div>
      <button class="close" title="Close (Esc)" aria-label="Close log details" @click="emit('close')">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
      </button>
    </header>

    <nav aria-label="Log views">
      <button :aria-pressed="!contextOpen && !raw" @click="raw = false; emit('context', false)">
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M10 10v10"/></svg>
        Overview
      </button>
      <button :aria-pressed="!contextOpen && raw" @click="raw = true; emit('context', false)">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16"/></svg>
        Raw
      </button>
      <button :aria-pressed="contextOpen" @click="emit('context', true)">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16M4 19h16M9 12h11"/><circle cx="4" cy="12" r="1.5"/></svg>
        Context
      </button>
      <router-link v-if="entry.trace_id" :to="'/trace/' + entry.trace_id">Full trace <span aria-hidden="true">↗</span></router-link>
    </nav>

    <div v-if="live" class="paused" role="status">Live updates paused while viewing this log</div>
    <div v-if="loadFailed" role="alert">Couldn’t load the complete log. <button @click="emit('retry')">Retry</button></div>

    <section v-if="!contextOpen && raw" class="scroll raw" aria-label="Raw message">
      <div class="tools">
        <strong>{{ formatted ? 'Formatted message' : 'Original message' }}</strong>
        <button v-if="message.payload" :aria-pressed="formatted" @click="formatted = !formatted">Format JSON</button>
        <button :aria-pressed="wrap" @click="wrap = !wrap">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M3 12h13a3 3 0 0 1 0 6h-5m2.5-2.5L11 18l2.5 2.5M3 18h3"/></svg>Wrap
        </button>
      </div>
      <pre :class="{ nowrap: !wrap }"><template v-if="formatted && tokens.length">{{ message.payload?.prefix }}{{ message.payload?.prefix ? '\n' : '' }}<span v-for="(token, i) in tokens" :key="i" :class="token.c">{{ token.t }}</span></template><template v-else>{{ entry.message }}</template></pre>
    </section>

    <section v-else-if="!contextOpen" class="scroll overview" aria-label="Log overview">
      <div class="summary">
        <h2 v-if="message.title" :class="{ multiline: message.title.length > 180 || message.title.includes('\n') }">{{ message.title }}</h2>
        <h2 v-else>{{ message.payload ? 'Structured log' : 'Empty message' }}</h2>
        <div v-if="message.caller" class="caller">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM13 2v7h7M8 13h8m-8 4h5"/></svg>
          {{ message.caller }}
        </div>
        <div v-if="message.error" class="error">
          <strong>Error</strong>
          <code>{{ message.error }}</code>
          <button class="icon" title="Copy error" aria-label="Copy error" @click="emit('copy', message.error, 'error')">
            <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 5V4a1 1 0 0 0-1-1H5a2 2 0 0 0-2 2v10a1 1 0 0 0 1 1h1"/></svg>
          </button>
        </div>
        <dl>
          <template v-if="entry.service_name"><dt>Service</dt><dd>{{ entry.service_name }}</dd></template>
          <template v-if="entry.trace_id"><dt>Trace ID</dt><dd><router-link :to="'/trace/' + entry.trace_id">{{ entry.trace_id }}</router-link></dd></template>
          <template v-if="entry.span_id"><dt>Span ID</dt><dd>{{ entry.span_id }}</dd></template>
          <template v-if="entry.event_name"><dt>Event</dt><dd>{{ entry.event_name }}</dd></template>
        </dl>
      </div>

      <div v-if="count" class="fields">
        <div class="field-tools">
          <h3>Fields <span>{{ count }}</span></h3>
          <label>
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.75"/><path d="m16 16 5 5"/></svg>
            <input v-model="search" type="search" aria-label="Search fields" placeholder="Search keys and values" @input="collapsed.clear()">
          </label>
        </div>
        <p v-if="!matches.length" role="status">No matching fields. <button @click="search = ''">Clear search</button></p>
        <div v-for="g in matches" :key="g.label" class="group">
          <button class="group-title" :aria-expanded="!collapsed.has(g.label)" @click="toggle(g.label)">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
            {{ g.label }} <span>{{ g.rows.length }}</span>
          </button>
          <template v-if="!collapsed.has(g.label)">
            <div v-for="row in g.rows" :key="row.key" class="field">
              <span class="key">{{ row.key }}</span>
              <code :class="row.type">{{ row.text || '""' }}</code>
              <div class="actions">
                <button v-if="row.filter" class="icon" :title="'Filter by ' + row.key" :aria-label="'Filter by ' + row.key" @click="emit('filter', row.filter, row.text)">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 4h18l-7 8v6l-4 2v-8z"/></svg>
                </button>
                <button class="icon" :title="'Copy ' + row.key" :aria-label="'Copy ' + row.key" @click="emit('copy', row.text, g.label + ':' + row.key)">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 5V4a1 1 0 0 0-1-1H5a2 2 0 0 0-2 2v10a1 1 0 0 0 1 1h1"/></svg>
                </button>
              </div>
            </div>
          </template>
        </div>
      </div>
      <footer>{{ entry._source === 'otel' ? 'Collected log' : 'Span event' }}</footer>
    </section>
  </div>
</template>

<style scoped src="../styles/components/LogInspector.css"></style>
