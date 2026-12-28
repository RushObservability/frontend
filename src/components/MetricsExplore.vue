<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted, nextTick } from 'vue'
import { useApi } from '../composables/useApi'
import { metricSelector } from '../lib/promqlNames'
import { settleWithLimit } from '../lib/settleWithLimit'
import type { PromMatrixResult } from '../types'

const props = defineProps<{
  metricNames: string[]
  timePreset: number
  customRange?: { from: string; to: string } | null
}>()

const emit = defineEmits<{
  select: [metric: string, query: string]
}>()

const api = useApi()

// ═══ Search & filter ═══
const search = ref('')
const activePrefix = ref<string | null>(null)
const sortMode = ref<'az' | 'type'>('az')
const pageSize = 24
const maxPreviewNames = 24
const visibleCount = ref(pageSize)

const counterSuffixes = ['_total', '_count', '_bucket', '_sum']

function looksLikeCounter(name: string): boolean {
  return counterSuffixes.some(s => name.endsWith(s))
}

function metricType(name: string): 'counter' | 'gauge' {
  return looksLikeCounter(name) ? 'counter' : 'gauge'
}

function suggestedQuery(name: string): string {
  const selector = metricSelector(name)
  return looksLikeCounter(name) ? `rate(${selector}[5m])` : selector
}

// ═══ Prefix extraction ═══
const prefixChips = computed(() => {
  const freq = new Map<string, number>()
  for (const name of props.metricNames) {
    // Group dotted OpenTelemetry/Datadog names (`http.server…`) as well as `http_…`.
    const idx = name.search(/[._]/)
    if (idx > 0) {
      const prefix = name.slice(0, idx + 1)
      freq.set(prefix, (freq.get(prefix) || 0) + 1)
    }
  }
  return [...freq.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([prefix, count]) => ({ prefix, count }))
})

// ═══ Filtered + sorted metrics ═══
// Sort once per name list and sort mode; filtering keeps that order, so a
// keystroke only filters.
const sortedMetrics = computed(() => {
  if (sortMode.value === 'type') {
    return [...props.metricNames].sort((a, b) => {
      const ta = metricType(a)
      const tb = metricType(b)
      if (ta === tb) return a.localeCompare(b)
      return ta === 'gauge' ? -1 : 1
    })
  }
  return [...props.metricNames].sort((a, b) => a.localeCompare(b))
})

const filteredMetrics = computed(() => {
  let list = sortedMetrics.value

  if (activePrefix.value) {
    list = list.filter(m => m.startsWith(activePrefix.value!))
  }

  if (search.value) {
    const lower = search.value.toLowerCase()
    list = list.filter(m => m.toLowerCase().includes(lower))
  }

  return list
})

const visibleMetrics = computed(() => filteredMetrics.value.slice(0, visibleCount.value))
const hasMore = computed(() => visibleCount.value < filteredMetrics.value.length)

function loadMore() {
  visibleCount.value += pageSize
}

function togglePrefix(prefix: string) {
  activePrefix.value = activePrefix.value === prefix ? null : prefix
  visibleCount.value = pageSize
}

function clearPrefix() {
  activePrefix.value = null
  visibleCount.value = pageSize
}

// Reset pagination on search/filter change
watch([search, activePrefix, sortMode], () => {
  visibleCount.value = pageSize
})

// ═══ Sparkline cache & lazy loading ═══
interface SparkData {
  values: number[]
  timestamps: number[]
}
const sparklineCache = new Map<string, SparkData>()
const sparklineLoading = new Set<string>()
const sparklineControllers = new Set<AbortController>()
let sparklineGeneration = 0
const cardRefs = ref<Map<string, HTMLElement>>(new Map())
let observer: IntersectionObserver | null = null
let disposed = false

// Reactive trigger for sparkline updates
const sparklineVersion = ref(0)

// ═══ Shared hover state ═══
const sharedHoverRatio = ref<number | null>(null) // 0-1 across x range

let supportsPreviews = true

async function loadPreviews(names: string[], signal: AbortSignal) {
  const end = props.customRange ? Date.parse(props.customRange.to) / 1000 : Math.floor(Date.now() / 1000)
  const start = props.customRange ? Date.parse(props.customRange.from) / 1000 : end - props.timePreset * 60
  const previews: Record<string, PromMatrixResult['values']> = Object.create(null)
  // The API rejects the entire batch if any single name exceeds its limits.
  const encoder = new TextEncoder()
  const batch = supportsPreviews
    ? names.filter(name => name.trim() && !/\p{Cc}/u.test(name) && encoder.encode(name).length <= 512)
    : []
  if (batch.length) {
    try {
      const range = { from: new Date(start * 1000).toISOString(), to: new Date(end * 1000).toISOString() }
      const result = await api.metricPreviews(batch, range, signal)
      if (batch.length === names.length) return result.previews
      Object.assign(previews, result.previews)
    } catch (error) {
      const status = (error as { status?: number }).status
      if (signal.aborted || (status !== 404 && status !== 405)) throw error
      supportsPreviews = false
    }
  }

  // Use individual queries only for older servers or names outside the batch contract.
  const step = Math.max(1, Math.floor((end - start) / 60))
  const remaining = names.filter(name => !Object.hasOwn(previews, name))
  await settleWithLimit(remaining, 4, async name => {
    if (signal.aborted) return
    const data = await api.promQueryRange(suggestedQuery(name), start, end, step, undefined, signal)
    previews[name] = data.result[0]?.values ?? []
  })
  return previews
}

async function fetchSparklines(names: string[]) {
  const generation = sparklineGeneration
  const controller = new AbortController()
  sparklineControllers.add(controller)
  for (const name of names) sparklineLoading.add(name)
  sparklineVersion.value++
  try {
    const previews = await loadPreviews(names, controller.signal)
    if (generation !== sparklineGeneration) return
    for (const name of names) {
      const samples = previews[name] ?? []
      sparklineCache.set(name, {
        values: samples.map(([, value]) => parseFloat(value)),
        timestamps: samples.map(([time]) => time),
      })
    }
  } catch {
    if (generation !== sparklineGeneration) return
    for (const name of names) sparklineCache.set(name, { values: [], timestamps: [] })
  } finally {
    sparklineControllers.delete(controller)
    if (generation === sparklineGeneration) {
      for (const name of names) sparklineLoading.delete(name)
      sparklineVersion.value++
    }
  }
}

// Sparkline SVG dimensions
const sparkW = 200
const sparkH = 48
const sparkPad = { top: 2, right: 2, bottom: 2, left: 2 }
const sparkInnerW = sparkW - sparkPad.left - sparkPad.right
const sparkInnerH = sparkH - sparkPad.top - sparkPad.bottom

function sparklinePath(metricName: string): string {
  void sparklineVersion.value
  const data = sparklineCache.get(metricName)
  if (!data || data.values.length < 2) return ''

  const { values } = data
  let min = Infinity, max = -Infinity
  for (const v of values) {
    if (v < min) min = v
    if (v > max) max = v
  }
  const range = max - min || 1

  let d = ''
  for (let i = 0; i < values.length; i++) {
    const x = sparkPad.left + (i / (values.length - 1)) * sparkInnerW
    const y = sparkPad.top + (1 - (values[i]! - min) / range) * sparkInnerH
    d += i === 0 ? `M${x.toFixed(1)},${y.toFixed(1)}` : ` L${x.toFixed(1)},${y.toFixed(1)}`
  }
  return d
}

function sparkYRange(metricName: string): { min: string; max: string } | null {
  void sparklineVersion.value
  const data = sparklineCache.get(metricName)
  if (!data || data.values.length < 2) return null
  let min = Infinity, max = -Infinity
  for (const v of data.values) {
    if (v < min) min = v
    if (v > max) max = v
  }
  return { min: formatAxisVal(min), max: formatAxisVal(max) }
}

function sparkTimeRange(metricName: string): { start: string; end: string } | null {
  void sparklineVersion.value
  const data = sparklineCache.get(metricName)
  if (!data || data.timestamps.length < 2) return null
  return {
    start: formatAxisTime(data.timestamps[0]!),
    end: formatAxisTime(data.timestamps[data.timestamps.length - 1]!),
  }
}

function formatAxisVal(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  if (n === Math.floor(n)) return String(n)
  if (n >= 1) return n.toFixed(1)
  if (n > 0) return n.toFixed(3)
  return '0'
}

function formatAxisTime(ts: number): string {
  const d = new Date(ts * 1000)
  return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`
}

function sparkCrosshairX(): number | null {
  if (sharedHoverRatio.value == null) return null
  return sparkPad.left + sharedHoverRatio.value * sparkInnerW
}

function sparkHoverValue(metricName: string): string | null {
  void sparklineVersion.value
  if (sharedHoverRatio.value == null) return null
  const data = sparklineCache.get(metricName)
  if (!data || data.values.length < 2) return null
  const idx = Math.round(sharedHoverRatio.value * (data.values.length - 1))
  return formatAxisVal(data.values[idx]!)
}

function handleSparkMouseMove(e: MouseEvent) {
  const target = (e.currentTarget as HTMLElement).querySelector('.sparkline-svg') as SVGSVGElement | null
  if (!target) return
  const rect = target.getBoundingClientRect()
  const ratio = (e.clientX - rect.left) / rect.width
  sharedHoverRatio.value = Math.max(0, Math.min(1, ratio))
}

function handleSparkMouseLeave() {
  sharedHoverRatio.value = null
}

function hasSparkline(metricName: string): boolean {
  void sparklineVersion.value
  const data = sparklineCache.get(metricName)
  return !!data
}

function hasSparklineData(metricName: string): boolean {
  void sparklineVersion.value
  const data = sparklineCache.get(metricName)
  return !!data && data.values.length >= 2
}

function isLoadingSparkline(metricName: string): boolean {
  void sparklineVersion.value
  return sparklineLoading.has(metricName) && !sparklineCache.has(metricName)
}

function setCardRef(el: any, metric: string) {
  if (el) {
    cardRefs.value.set(metric, el as HTMLElement)
  } else {
    // Vue passes null on unmount; keeping the card would re-observe a detached node.
    cardRefs.value.delete(metric)
  }
}

function setupObserver() {
  if (observer) observer.disconnect()

  observer = new IntersectionObserver(
    (entries, source) => {
      if (disposed || source !== observer) return
      const visible = new Set<string>()
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        const name = (entry.target as HTMLElement).dataset.metric
        if (name && !sparklineCache.has(name) && !sparklineLoading.has(name)) visible.add(name)
      }
      const names = [...visible]
      // Re-observing after Load more can include cards from several pages.
      for (let i = 0; i < names.length; i += maxPreviewNames) {
        void fetchSparklines(names.slice(i, i + maxPreviewNames))
      }
    },
    { rootMargin: '100px' }
  )

  nextTick(() => {
    if (disposed || !observer) return
    for (const [, el] of cardRefs.value) {
      observer!.observe(el)
    }
  })
}

// Re-observe when visible metrics change
watch(visibleMetrics, () => {
  nextTick(() => {
    if (!observer) return
    observer.disconnect()
    for (const [, el] of cardRefs.value) {
      observer.observe(el)
    }
  })
}, { flush: 'post' })

function handleSelect(metric: string) {
  emit('select', metric, suggestedQuery(metric))
}

watch([() => props.timePreset, () => props.customRange], () => {
  sparklineGeneration++
  for (const controller of sparklineControllers) controller.abort()
  sparklineCache.clear()
  sparklineLoading.clear()
  sparklineVersion.value++
  setupObserver()
})

onMounted(() => {
  setupObserver()
})

onUnmounted(() => {
  disposed = true
  sparklineGeneration++
  for (const controller of sparklineControllers) controller.abort()
  if (observer) observer.disconnect()
})
</script>

<template>
  <div class="explore-container">
    <!-- ═══ Search bar ═══ -->
    <div class="explore-toolbar">
      <div class="search-wrapper">
        <input
          v-model="search"
          class="search-input mono"
          placeholder="Search metrics..."
          type="text"
        />
        <span class="search-count">
          {{ filteredMetrics.length }}/{{ metricNames.length }} metrics
        </span>
      </div>
      <div class="sort-toggle">
        <button
          class="sort-btn"
          :class="{ active: sortMode === 'az' }"
          @click="sortMode = 'az'"
        >
          A-Z
        </button>
        <button
          class="sort-btn"
          :class="{ active: sortMode === 'type' }"
          @click="sortMode = 'type'"
        >
          Type
        </button>
      </div>
    </div>

    <!-- ═══ Prefix chips ═══ -->
    <div v-if="prefixChips.length" class="prefix-bar">
      <button
        class="prefix-chip"
        :class="{ active: !activePrefix }"
        @click="clearPrefix"
      >
        All
      </button>
      <button
        v-for="chip in prefixChips"
        :key="chip.prefix"
        class="prefix-chip mono"
        :class="{ active: activePrefix === chip.prefix }"
        @click="togglePrefix(chip.prefix)"
      >
        {{ chip.prefix }}*
        <span class="prefix-count">{{ chip.count }}</span>
      </button>
    </div>

    <!-- ═══ Card grid ═══ -->
    <div v-if="filteredMetrics.length" class="card-grid">
      <div
        v-for="metric in visibleMetrics"
        :key="metric"
        :ref="(el) => setCardRef(el, metric)"
        :data-metric="metric"
        class="metric-card"
      >
        <div class="card-header">
          <span class="card-name mono">{{ metric }}</span>
          <span
            class="type-badge"
            :class="metricType(metric)"
          >
            {{ metricType(metric) }}
          </span>
        </div>
        <div
          class="card-sparkline"
          @mousemove="handleSparkMouseMove"
          @mouseleave="handleSparkMouseLeave"
        >
          <div v-if="isLoadingSparkline(metric)" class="sparkline-loading">
            <div class="sparkline-pulse"></div>
          </div>
          <template v-else-if="hasSparklineData(metric)">
            <!-- Y-axis labels -->
            <div class="spark-y-axis" v-if="sparkYRange(metric)">
              <span class="spark-y-label mono">{{ sparkYRange(metric)!.max }}</span>
              <span class="spark-y-label mono">{{ sparkYRange(metric)!.min }}</span>
            </div>
            <!-- Chart area -->
            <div class="spark-chart-area">
              <svg
                :viewBox="`0 0 ${sparkW} ${sparkH}`"
                class="sparkline-svg"
                preserveAspectRatio="none"
              >
                <path
                  :d="sparklinePath(metric)"
                  fill="none"
                  :stroke="metricType(metric) === 'counter' ? 'var(--amber)' : 'var(--ok)'"
                  stroke-width="1"
                  vector-effect="non-scaling-stroke"
                  stroke-linejoin="round"
                  stroke-linecap="round"
                />
                <!-- Shared crosshair -->
                <template v-if="sparkCrosshairX() != null">
                  <line
                    :x1="sparkCrosshairX()!" :y1="0"
                    :x2="sparkCrosshairX()!" :y2="sparkH"
                    stroke="var(--text-muted)" stroke-width="0.5" stroke-dasharray="2 1" vector-effect="non-scaling-stroke"
                  />
                </template>
              </svg>
              <!-- Hover value badge -->
              <div
                v-if="sparkHoverValue(metric) != null"
                class="spark-hover-value mono"
                :style="{ left: (sharedHoverRatio! * 100) + '%' }"
              >
                {{ sparkHoverValue(metric) }}
              </div>
              <!-- X-axis labels -->
              <div class="spark-x-axis" v-if="sparkTimeRange(metric)">
                <span class="spark-x-label mono">{{ sparkTimeRange(metric)!.start }}</span>
                <span class="spark-x-label mono">{{ sparkTimeRange(metric)!.end }}</span>
              </div>
            </div>
          </template>
          <div v-else-if="hasSparkline(metric)" class="sparkline-empty">
            No samples in this range
          </div>
        </div>
        <div class="card-footer">
          <span class="card-query mono">{{ suggestedQuery(metric) }}</span>
          <button class="select-btn" @click="handleSelect(metric)">
            Select
          </button>
        </div>
      </div>
    </div>

    <!-- ═══ Empty state ═══ -->
    <div v-else class="explore-empty">
      <div class="empty-icon">&#9707;</div>
      <div>No metrics match your filter</div>
    </div>

    <!-- ═══ Load more ═══ -->
    <div v-if="hasMore" class="load-more-row">
      <button class="load-more-btn" @click="loadMore">
        Load more ({{ filteredMetrics.length - visibleCount }} remaining)
      </button>
    </div>
  </div>
</template>

<style scoped src="../styles/components/MetricsExplore.css"></style>
