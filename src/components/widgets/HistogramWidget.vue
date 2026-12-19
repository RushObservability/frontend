<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { valueScale } from '../../lib/chartPresentation'
import { histogramAxisTicks, type HistogramBin } from '../../lib/histogram'

const props = withDefaults(defineProps<{
  bins: HistogramBin[]
  markers?: Array<{ position: number; label: string; value?: string; color?: string }>
  minLabel?: string
  maxLabel?: string
  color?: string
  unit?: string
  axisUnit?: string
}>(), {
  markers: () => [],
  minLabel: '',
  maxLabel: '',
  color: 'var(--purple, #8b5cf6)',
  unit: 'events',
  axisUnit: '',
})

const width = ref(600)
const height = ref(140)
const pad = { top: 12, right: 14, bottom: 20, left: 46 }
const plotWidth = computed(() => width.value - pad.left - pad.right)
const plotHeight = computed(() => Math.max(1, height.value - pad.top - pad.bottom))
const hoveredIndex = ref<number | null>(null)
const plotEl = ref<HTMLElement | null>(null)
let resizeObserver: ResizeObserver | undefined
onMounted(() => {
  if (!plotEl.value) return
  resizeObserver = new ResizeObserver(([entry]) => {
    if (!entry || !entry.contentRect.width) return
    width.value = Math.max(140, entry.contentRect.width)
    height.value = Math.max(60, entry.contentRect.height)
  })
  resizeObserver.observe(plotEl.value)
})
onBeforeUnmount(() => resizeObserver?.disconnect())

const xTicks = computed(() => {
  const numeric = histogramAxisTicks(props.bins, plotWidth.value, props.axisUnit)
  if (numeric.length) return numeric
  if (!props.bins.length) return []
  return [
    { position: 0, label: props.minLabel || props.bins[0]!.key },
    { position: 1, label: props.maxLabel || props.bins[props.bins.length - 1]!.key },
  ]
})
const numericBins = computed(() => props.bins.length > 0 && props.bins.every(bin => Number.isFinite(bin.lower) && Number.isFinite(bin.upper)))

const scale = computed(() => valueScale(0, Math.max(...props.bins.map(bin => bin.count), 1), plotHeight.value, true))
const bars = computed(() => {
  const step = plotWidth.value / Math.max(props.bins.length, 1)
  const barWidth = numericBins.value ? step : Math.max(1, step - Math.min(5, step * 0.22))
  return props.bins.map((bin, index) => {
    const barHeight = (bin.count / scale.value.max) * plotHeight.value
    return {
      ...bin,
      x: pad.left + index * step + (step - barWidth) / 2,
      y: pad.top + plotHeight.value - barHeight,
      width: barWidth,
      height: Math.max(0, barHeight),
    }
  })
})
const yTicks = computed(() => scale.value.ticks.map(value => ({
  value,
  y: pad.top + plotHeight.value - (value / scale.value.max) * plotHeight.value,
  label: formatCount(value),
})))
const markerLines = computed(() => props.markers.map(marker => ({
  ...marker,
  x: pad.left + Math.max(0, Math.min(1, marker.position)) * plotWidth.value,
  color: marker.color || 'var(--text-secondary)',
})))
const hovered = computed(() => hoveredIndex.value === null ? null : bars.value[hoveredIndex.value] ?? null)
const tooltipLeft = computed(() => {
  if (!hovered.value) return '50%'
  return `${((hovered.value.x + hovered.value.width / 2) / width.value) * 100}%`
})

function formatCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`
  return Math.round(value).toLocaleString()
}

function onPointerMove(event: PointerEvent) {
  if (!props.bins.length) return
  const rect = (event.currentTarget as SVGSVGElement).getBoundingClientRect()
  const x = ((event.clientX - rect.left) / Math.max(rect.width, 1)) * width.value
  const position = (x - pad.left) / plotWidth.value
  hoveredIndex.value = position < 0 || position > 1 ? null : Math.min(props.bins.length - 1, Math.floor(position * props.bins.length))
}

function inspectBucket(event: KeyboardEvent) {
  const last = props.bins.length - 1
  if (last < 0) return
  switch (event.key) {
    case 'Home': hoveredIndex.value = 0; break
    case 'End': hoveredIndex.value = last; break
    case 'ArrowLeft': hoveredIndex.value = Math.max(0, (hoveredIndex.value ?? last + 1) - 1); break
    case 'ArrowRight': hoveredIndex.value = Math.min(last, (hoveredIndex.value ?? -1) + 1); break
    case 'Escape':
      if (hoveredIndex.value == null) return
      hoveredIndex.value = null
      break
    default: return
  }
  event.preventDefault()
  event.stopPropagation()
}
</script>

<template>
  <div class="histogram-widget">
    <div ref="plotEl" class="histogram-plot" :tabindex="bins.length ? 0 : undefined"
      role="group" aria-label="Histogram. Use arrow keys to inspect buckets."
      @keydown="inspectBucket" @blur="hoveredIndex = null">
      <svg
        :viewBox="`0 0 ${width} ${height}`"
        preserveAspectRatio="none"
        class="histogram-svg"
        @pointermove="onPointerMove"
        @pointerleave="hoveredIndex = null"
      >
        <line
          v-for="tick in yTicks"
          :key="tick.value"
          :x1="pad.left"
          :y1="tick.y"
          :x2="width - pad.right"
          :y2="tick.y"
          class="histogram-grid"
        />
        <line
          v-for="tick in xTicks"
          :key="`grid-x-${tick.position}`"
          :x1="pad.left + tick.position * plotWidth"
          :x2="pad.left + tick.position * plotWidth"
          :y1="pad.top"
          :y2="pad.top + plotHeight"
          class="histogram-grid histogram-grid--vertical"
        />
        <rect
          v-for="(bar, index) in bars"
          :key="`${bar.key}-${index}`"
          :x="bar.x"
          :y="bar.y"
          :width="bar.width"
          :height="bar.height"
          :fill="color"
          :opacity="hoveredIndex === null || hoveredIndex === index ? .84 : .38"
          :rx="numericBins ? 0 : 1.5"
        />
        <g v-for="marker in markerLines" :key="marker.label">
          <line
            :x1="marker.x"
            :x2="marker.x"
            :y1="pad.top"
            :y2="pad.top + plotHeight"
            :stroke="marker.color"
            stroke-width="1"
            stroke-dasharray="4 3"
            vector-effect="non-scaling-stroke"
          />
        </g>
      </svg>
      <!-- Match time-series axes without stretching glyphs with the SVG geometry. -->
      <div class="histogram-axis-layer" aria-hidden="true">
        <span
          v-for="tick in yTicks"
          :key="`label-${tick.value}`"
          class="histogram-axis histogram-axis--left"
          :style="{ left: `${((pad.left - 6) / width) * 100}%`, top: `${(tick.y / height) * 100}%` }"
        >{{ tick.label }}</span>
        <span
          v-for="tick in xTicks"
          :key="`label-x-${tick.position}`"
          class="histogram-axis histogram-axis--bottom"
          :class="{ 'histogram-axis--start': tick.position === 0, 'histogram-axis--end': tick.position === 1 }"
          :style="{ left: `${((pad.left + tick.position * plotWidth) / width) * 100}%` }"
        >{{ tick.label }}</span>
      </div>
      <div v-if="hovered" class="histogram-tooltip" role="status" :class="{ 'histogram-tooltip--flip': hoveredIndex !== null && hoveredIndex >= bins.length / 2 }" :style="{ left: tooltipLeft }">
        <span class="histogram-tooltip-key">{{ hovered.key }}</span>
        <strong>{{ hovered.count.toLocaleString() }} {{ unit }}</strong>
      </div>
    </div>
    <div v-if="markerLines.length" class="histogram-legend">
      <span v-for="marker in markerLines" :key="`legend-${marker.label}`" class="histogram-legend-item">
        <span class="histogram-legend-line" :style="{ background: marker.color }"></span>
        {{ marker.label }}<b v-if="marker.value">{{ marker.value }}</b>
      </span>
    </div>
  </div>
</template>

<style scoped src="../../styles/widgets/HistogramWidget.css"></style>
