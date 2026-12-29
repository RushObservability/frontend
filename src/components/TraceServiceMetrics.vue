<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import DataTable from './DataTable.vue'
import { nearestMinute } from '../lib/traceInspector'
import { useApi } from '../composables/useApi'
import { parseInvestigationTimestamp } from '../lib/investigationTime'
import type { TimeseriesBucket } from '../types'

const props = defineProps<{ service: string; time: number }>()
const api = useApi()
const minute = 60_000
const buckets = ref<TimeseriesBucket[]>([])
const loading = ref(false)
const failed = ref(false)
const retry = ref(0)
const cursor = ref<number | null>(null)
watch([() => props.service, () => props.time, retry], async ([service, time], _, onCleanup) => {
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  buckets.value = []
  failed.value = false
  cursor.value = null
  loading.value = !!(service && time)
  if (!loading.value) return
  try {
    const result = await api.queryTimeseries({
      time_range: { from: new Date(time - 15 * minute).toISOString(), to: new Date(time + 15 * minute).toISOString() },
      filters: [{ field: 'service_name', op: '=', value: service }], interval: '1m',
    }, undefined, controller.signal)
    if (!controller.signal.aborted) buckets.value = result.buckets ?? []
  } catch {
    if (!controller.signal.aborted) failed.value = true
  } finally {
    if (!controller.signal.aborted) loading.value = false
  }
}, { immediate: true })

function ms(value: number) { return value >= 1000 ? (value / 1000).toFixed(2) + 's' : +value.toFixed(2) + 'ms' }
function clock(time: number) { return new Date(time).toLocaleTimeString('en-US', { hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }) }
const summary = computed(() => {
  let count = 0, errors = 0, total = 0
  for (const b of buckets.value) {
    count += b.count
    errors += b.error_count
    total += b.avg_duration_ms * b.count
  }
  return { count, errors, avg: total / (count || 1) }
})
const points = computed(() => buckets.value.map(b => ({
  ...b, time: parseInvestigationTimestamp(b.bucket), rate: b.count ? b.error_count / b.count * 100 : 0,
})).filter(b => Number.isFinite(b.time)).sort((a, b) => a.time - b.time))
const times = computed(() => points.value.map(p => p.time))
const chartTypes = [
  { label: 'Requests / min', keys: ['count'], format: (v: number) => v.toLocaleString() },
  { label: 'Error rate', keys: ['rate'], format: (v: number) => +v.toFixed(2) + '%' },
  { label: 'Latency', keys: ['p50_ms', 'p95_ms', 'p99_ms'], format: ms },
] as const
const charts = computed(() => chartTypes.map(chart => {
  const series = chart.keys.map(key => points.value.map(p => p[key]))
  const max = Math.max(...series.flat(), 0)
  return {
    ...chart, max, series,
    paths: series.map(values => values.map((v, i) => {
      const t = points.value[i]!.time
      const move = !i || t - points.value[i - 1]!.time > minute
      return (move ? 'M' : 'L') + x(t) + ' ' + (84 - 80 * v / (max || 1)) + (move ? 'h0.1' : '')
    }).join(' ')),
  }
}))
function x(time: number) { return Math.max(0, Math.min(600, 300 + (time - props.time) / minute * 20)) }
function hover(event: MouseEvent) {
  const rect = (event.currentTarget as SVGElement).getBoundingClientRect()
  const fraction = (event.clientX - rect.left) / rect.width
  cursor.value = nearestMinute(times.value, props.time + (fraction - .5) * 30 * minute)
}
</script>

<template>
  <section class="metrics" aria-label="Service metrics">
    <p v-if="loading" role="status">Loading service metrics…</p>
    <p v-else-if="failed" role="alert">Couldn’t load service metrics. <button @click="retry++">Retry</button></p>
    <p v-else-if="!summary.count || !points.length">No service metrics around this span.</p>
    <template v-else>
      <p>Service traffic · 15 minutes before and after this span</p>
      <div class="stats">
        <span><strong>{{ summary.count.toLocaleString() }}</strong> requests</span>
        <span><strong>{{ summary.errors.toLocaleString() }}</strong> errors ({{ (summary.errors / summary.count * 100).toFixed(2) }}%)</span>
        <span><strong>{{ ms(summary.avg) }}</strong> average latency</span>
      </div>
      <div v-for="chart in charts" :key="chart.label" class="chart" :class="{ errors: chart.keys[0] === 'rate' }">
        <div class="title">
          <strong>{{ chart.label }}</strong>
          <span v-if="cursor !== null">{{ clock(points[cursor]!.time) }}</span>
          <span v-for="(values, index) in chart.series" :key="index" :class="'series-' + index">
            {{ chart.keys.length > 1 ? chart.keys[index]!.split('_')[0] : '' }}
            {{ cursor !== null ? chart.format(values[cursor]!) : '' }}
          </span>
        </div>
        <div class="plot">
          <span>{{ chart.format(chart.max) }}</span>
          <svg viewBox="0 0 600 86" preserveAspectRatio="none" role="img" :aria-label="chart.label + ' by minute'"
            @mousemove="hover" @mouseleave="cursor = null">
            <path d="M0 4h600M0 44h600M0 84h600" class="grid"/>
            <path d="M300 1v84" class="marker"/>
            <path v-for="(path, i) in chart.paths" :key="i" :d="path" :class="'series-' + i"/>
            <path v-if="cursor !== null" :d="'M' + x(points[cursor]!.time) + ' 0v85'" class="cursor"/>
          </svg>
          <div class="labels"><span>{{ clock(time - 15 * minute) }}</span><span>Span start</span><span>{{ clock(time + 15 * minute) }}</span></div>
        </div>
      </div>
      <details>
        <summary>Minute-by-minute values</summary>
        <DataTable bare>
          <thead><tr><th>Time</th><th>Requests</th><th>Errors</th><th>p50</th><th>p95</th><th>p99</th></tr></thead>
          <tbody><tr v-for="p in points" :key="p.bucket"><td>{{ clock(p.time) }}</td><td>{{ p.count }}</td><td>{{ p.error_count }}</td><td>{{ ms(p.p50_ms) }}</td><td>{{ ms(p.p95_ms) }}</td><td>{{ ms(p.p99_ms) }}</td></tr></tbody>
        </DataTable>
      </details>
    </template>
  </section>
</template>

<style scoped>
.metrics { color: var(--text-secondary); font-size: 13px; font-variant-numeric: tabular-nums; }
button, summary { color: var(--accent-hover); cursor: pointer; }
.stats, .title, .labels { display: flex; align-items: baseline; gap: 8px 20px; flex-wrap: wrap; }
.stats { padding: 10px 0 18px; }
strong { color: var(--text-primary); font-weight: 650; }
.chart { border-top: 1px solid var(--border-subtle); padding: 14px 0; }
.title { margin-bottom: 10px; gap: 5px 12px; font-size: 12px; }
.title strong { margin-right: auto; font-size: 13px; }
.plot { position: relative; padding-left: 58px; font-size: 11px; }
.plot > span { position: absolute; left: 0; top: -3px; }
svg { display: block; width: 100%; height: 86px; cursor: crosshair; }
path { stroke: currentColor; stroke-width: 1.6; fill: none; vector-effect: non-scaling-stroke; stroke-linecap: round; }
.grid { stroke: var(--border-subtle); stroke-width: 1; }
.marker { stroke-dasharray: 3 4; stroke-width: 1; }
.cursor { stroke: var(--text-primary); stroke-width: 1; }
.series-0 { color: var(--accent); }
.series-1 { color: var(--purple, #9273cd); }
.series-2, .errors .series-0 { color: var(--error); }
.labels { justify-content: space-between; margin-top: 4px; }
details { overflow-x: auto; }
td, th { text-align: right; }
</style>
