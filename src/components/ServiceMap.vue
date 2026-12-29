<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import type { GraphEdge, GraphNode } from '../types'
import { flowPeriod, layoutMap, linkKey, neighborhood, nodeHeight, nodeWidth } from '../lib/serviceMap'

const props = defineProps<{ nodes: GraphNode[]; edges: GraphEdge[]; minutes: number }>()
const emit = defineEmits<{ open: [name: string] }>()
const search = ref('')
const visible = computed(() => neighborhood(props.nodes, props.edges, search.value))
const services = computed(() => new Map(props.nodes.map(n => [n.service_name, n])))
const links = computed(() => new Map(visible.value.links.map(e => [linkKey(e), e])))
const peak = computed(() => props.edges.reduce((max, e) => Math.max(max, e.request_count), 0))

const canvas = ref<SVGSVGElement>()
const size = ref({ width: 0, height: 0 })
const narrow = computed(() => size.value.width > 0 && size.value.width < 600)

// Polling changes counts and response order. Only reroute when the topology changes.
const scene = shallowRef<ReturnType<typeof layoutMap>>()
watch(() => JSON.stringify([visible.value.names, [...links.value.keys()].sort(), narrow.value]), () => {
  scene.value = layoutMap(visible.value.names, visible.value.links, narrow.value)
}, { immediate: true })
const cards = computed(() => Array.from(scene.value!.nodes, ([name, point]) => ({ ...point, node: services.value.get(name)! })))
const routes = computed(() => scene.value!.paths.map(p => ({ ...p, edge: links.value.get(p.key)! })))

type Selection = { service: string } | { link: string }
const selected = ref<Selection>()
const hover = ref<Selection>()
const service = computed(() => selected.value && 'service' in selected.value ? services.value.get(selected.value.service) : undefined)
const link = computed(() => selected.value && 'link' in selected.value ? links.value.get(selected.value.link) : undefined)
const detail = computed(() => service.value ?? link.value)
const neighbors = computed(() => {
  const name = service.value?.service_name
  return visible.value.links.filter(e => e.source === name || e.target === name).sort((a, b) => b.request_count - a.request_count)
})
const inspector = ref<HTMLElement>()
let returnFocus: HTMLElement | SVGElement | null = null
watch(selected, (next, previous) => {
  if (next) {
    if (!previous) returnFocus = canvas.value?.querySelector('[aria-pressed="true"]') ?? null
    inspector.value?.focus({ preventScroll: true })
    inspector.value?.scrollTo(0, 0)
    if (narrow.value) inspector.value?.scrollIntoView({ block: 'nearest' })
  } else if (document.activeElement === document.body) {
    returnFocus?.focus({ preventScroll: true })
  }
}, { flush: 'post' })

const highlight = computed(() => {
  const active = hover.value ?? selected.value
  if (!active) return
  const names = new Set<string>()
  const keys = new Set<string>()
  if ('service' in active) names.add(active.service)
  for (const [key, e] of links.value) {
    if ('link' in active ? active.link === key : e.source === active.service || e.target === active.service) {
      names.add(e.source)
      names.add(e.target)
      keys.add(key)
    }
  }
  return { names, keys }
})

function health(item: GraphNode | GraphEdge) {
  if (!item.request_count) return 'idle'
  const ratio = item.error_count / item.request_count
  return ratio > 0.1 ? 'unhealthy' : ratio > 0.01 ? 'degraded' : 'healthy'
}
function errors(item: GraphNode | GraphEdge) {
  if (!item.request_count) return '—'
  const pct = 100 * item.error_count / item.request_count
  if (pct && pct < 0.1) return '<0.1%'
  return pct.toFixed(1) + '%'
}
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })
function rate(count: number) {
  const r = count / (props.minutes * 60)
  if (r > 0 && r < 0.01) return '<0.01'
  return r < 1 ? Number(r.toFixed(2)).toString() : compact.format(r)
}
function duration(ms: number) {
  if (!Number.isFinite(ms)) return '—'
  if (ms >= 1000) return Number((ms / 1000).toFixed(2)) + 's'
  if (ms > 0 && ms < 1) return Math.round(ms * 1000) + 'µs'
  return Number(ms.toFixed(1)) + 'ms'
}

const media = window.matchMedia('(prefers-reduced-motion: reduce)')
const paused = ref(media.matches)
function motionChanged() { paused.value = media.matches }
const observer = new ResizeObserver(([entry]) => {
  if (entry) size.value = { width: entry.contentRect.width, height: entry.contentRect.height }
})
onMounted(() => {
  observer.observe(canvas.value!)
  media.addEventListener('change', motionChanged)
})
onUnmounted(() => {
  observer.disconnect()
  media.removeEventListener('change', motionChanged)
})

const zoom = ref(1)
const pan = ref({ x: 0, y: 0 })
const fit = computed(() => Math.min(1.25, size.value.width / scene.value!.width, size.value.height / scene.value!.height))
const scale = computed(() => fit.value * zoom.value)
const transform = computed(() => {
  const x = (size.value.width - scene.value!.width * scale.value) / 2 + pan.value.x
  const y = (size.value.height - scene.value!.height * scale.value) / 2 + pan.value.y
  return `translate(${x} ${y}) scale(${scale.value})`
})
function resetView() {
  zoom.value = 1
  pan.value = { x: 0, y: 0 }
}
watch(scene, () => {
  resetView()
  hover.value = undefined
  if (selected.value && !detail.value) selected.value = undefined
})
watch(search, () => { selected.value = undefined })
function zoomBy(factor: number, x = 0, y = 0) {
  const next = Math.max(0.5, Math.min(zoom.value * factor, 3 / fit.value))
  const k = next / zoom.value
  pan.value = { x: x + (pan.value.x - x) * k, y: y + (pan.value.y - y) * k }
  zoom.value = next
}
function wheel(event: WheelEvent) {
  const rect = canvas.value!.getBoundingClientRect()
  zoomBy(event.deltaY < 0 ? 1.12 : 1 / 1.12, event.clientX - rect.left - rect.width / 2, event.clientY - rect.top - rect.height / 2)
}
let origin: { x: number; y: number; id: number } | undefined
const dragging = ref(false)
let moved = false
function start(e: PointerEvent) {
  if (e.button !== 0 || !e.isPrimary) return
  origin = { x: e.clientX - pan.value.x, y: e.clientY - pan.value.y, id: e.pointerId }
  moved = false
}
function move(e: PointerEvent) {
  if (!origin || origin.id !== e.pointerId) return
  const x = e.clientX - origin.x, y = e.clientY - origin.y
  if (!moved && Math.hypot(x - pan.value.x, y - pan.value.y) < 4) return
  if (!moved) canvas.value!.setPointerCapture(e.pointerId)
  dragging.value = moved = true
  pan.value = { x, y }
}
function stop() {
  dragging.value = false
  origin = undefined
}
function canvasClick(e: MouseEvent) {
  if (moved && e.detail) e.stopPropagation()
  else if (e.target === canvas.value) selected.value = undefined
}
</script>

<template>
  <section class="service-map" aria-label="Service map" @keydown.esc="selected = undefined">
    <header class="map-tools">
      <label class="map-search">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="6.5"/><path d="m15 15 6 6"/></svg>
        <input v-model="search" type="search" aria-label="Find a service and its connections" placeholder="Find a service…" />
      </label>
      <span class="map-count" role="status">{{ visible.names.length }} {{ visible.names.length === 1 ? 'service' : 'services' }} · {{ links.size }} {{ links.size === 1 ? 'connection' : 'connections' }}</span>
      <div class="map-actions">
        <button v-if="links.size" class="flow-switch" :title="paused ? 'Animate traffic flow' : 'Pause traffic flow'" @click="paused = !paused">
          <svg v-if="paused" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4v16l13-8z"/></svg>
          <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14M16 5v14" stroke-width="3"/></svg>
          {{ paused ? 'Play flow' : 'Pause flow' }}
        </button>
        <div class="map-zoom">
          <button aria-label="Zoom out" title="Zoom out" @click="zoomBy(1 / 1.25)"><svg viewBox="0 0 24 24"><path d="M5 12h14"/></svg></button>
          <button class="percent" title="Reset zoom" @click="resetView">{{ Math.round(zoom * 100) }}%</button>
          <button aria-label="Zoom in" title="Zoom in" @click="zoomBy(1.25)"><svg viewBox="0 0 24 24"><path d="M5 12h14M12 5v14"/></svg></button>
          <button aria-label="Fit to view" title="Fit to view" @click="resetView"><svg viewBox="0 0 24 24"><path d="M4 9V4h5m6 0h5v5m0 6v5h-5M9 20H4v-5"/></svg></button>
        </div>
      </div>
    </header>

    <div class="map-body">
      <div class="map-stage">
        <svg ref="canvas" class="map-canvas" :class="{ dragging, paused, compact: scale < 0.68 }"
          role="group" aria-label="Service dependencies" @wheel.prevent="wheel"
          @pointerdown="start" @pointermove="move" @pointerleave="stop" @pointerup="stop" @pointercancel="stop"
          @click.capture="canvasClick">
          <defs>
            <pattern id="map-dots" width="20" height="20" patternUnits="userSpaceOnUse">
              <circle cx="1" cy="1" r="0.9" fill="var(--border-default)" />
            </pattern>
            <marker v-for="state in ['healthy','degraded','unhealthy','idle']" :id="'arrow-' + state" :key="state"
              viewBox="0 0 9 10" markerWidth="9" markerHeight="10" markerUnits="userSpaceOnUse" refX="9" refY="5" orient="auto">
              <path :class="state" d="M0 0 9 5 0 10 2.5 5Z" fill="var(--line)"/>
            </marker>
          </defs>
          <rect width="100%" height="100%" fill="url(#map-dots)" pointer-events="none" />
          <g :transform="transform">
            <g v-for="{key, path, edge, label} in routes" :key="key"
              class="connection" :class="[health(edge), { muted: highlight && !highlight.keys.has(key), picked: edge === link }]"
              role="button" tabindex="0" :aria-label="`${edge.source} to ${edge.target}, ${rate(edge.request_count)} calls/s, ${errors(edge)} errors, ${duration(edge.avg_duration_ms)} average`"
              :aria-pressed="edge === link" @pointerenter="hover = { link: key }" @pointerleave="hover = undefined"
              @click="selected = { link: key }" @keydown.enter.prevent="selected = { link: key }" @keydown.space.prevent="selected = { link: key }">
              <title>{{ edge.source }} → {{ edge.target }} · {{ edge.request_count.toLocaleString() }} calls · {{ errors(edge) }} errors · {{ duration(edge.avg_duration_ms) }} avg</title>
              <path class="hit" :d="path"/>
              <path class="track" :d="path" :marker-end="`url(#arrow-${health(edge)})`"/>
              <path v-if="edge.request_count > 0" class="flow" :d="path" :style="{animationDuration: flowPeriod(edge.request_count, peak) + 's'}"/>
              <g class="rate" :transform="`translate(${label.x} ${label.y})`">
                <rect x="-38" y="-12" width="76" height="24" rx="6"/>
                <text text-anchor="middle" y="4">{{ rate(edge.request_count) }}/s</text>
              </g>
            </g>

            <foreignObject v-for="{node, x, y} in cards" :key="node.service_name" :x="x - nodeWidth / 2" :y="y - nodeHeight / 2"
              :width="nodeWidth" :height="nodeHeight" class="node" :class="[health(node), { muted: highlight && !highlight.names.has(node.service_name), picked: node === service, match: search && visible.matches.has(node.service_name) }]"
              @pointerenter="hover = { service: node.service_name }" @pointerleave="hover = undefined">
              <div class="node-box">
                <button class="node-main" :title="node.service_name" :aria-pressed="node === service"
                  :aria-label="`Inspect ${node.service_name}, ${health(node)}, ${rate(node.request_count)} spans/s, ${errors(node)} errors, P95 ${duration(node.p95_ms)}`"
                  @click="selected = { service: node.service_name }">
                  <span class="node-heading"><span class="health" aria-hidden="true"></span><b>{{ node.service_name }}</b></span>
                  <span class="node-metrics">
                    <span>Spans/s<strong>{{ rate(node.request_count) }}</strong></span>
                    <span>Errors<strong class="error-rate">{{ errors(node) }}</strong></span>
                    <span>P95<strong>{{ duration(node.p95_ms) }}</strong></span>
                  </span>
                </button>
                <button class="node-jump" :aria-label="'Open service ' + node.service_name" title="Open service" @click="emit('open', node.service_name)">
                  <svg viewBox="0 0 24 24"><path d="M6 18 18 6M7 6h11v11"/></svg>
                </button>
              </div>
            </foreignObject>
          </g>
        </svg>
        <div v-if="!cards.length" class="no-matches">No matching services <button @click="search = ''">Clear search</button></div>
      </div>

      <aside v-if="detail" ref="inspector" tabindex="-1" class="inspector" :class="health(detail)" aria-label="Map details">
        <header>
          <span>{{ service ? 'Service' : 'Connection' }}</span>
          <button aria-label="Close details" @click="selected = undefined"><svg viewBox="0 0 24 24"><path d="m6 6 12 12M6 18 18 6"/></svg></button>
        </header>
        <h2 v-if="service">{{ service.service_name }}</h2>
        <h2 v-else-if="link">{{ link.source }} → {{ link.target }}</h2>
        <div class="verdict"><span class="health"></span>{{ health(detail) }}</div>
        <dl>
          <dt>{{ service ? 'Spans' : 'Calls' }}</dt><dd>{{ detail.request_count.toLocaleString() }}</dd>
          <dt>{{ service ? 'Spans/s' : 'Calls/s' }}</dt><dd>{{ rate(detail.request_count) }}</dd>
          <dt>Errors</dt><dd class="error-rate">{{ detail.error_count.toLocaleString() }} ({{ errors(detail) }})</dd>
          <dt>Average latency</dt><dd>{{ duration(detail.avg_duration_ms) }}</dd>
          <template v-if="service">
            <dt>P50</dt><dd>{{ duration(service.p50_ms) }}</dd>
            <dt>P95</dt><dd>{{ duration(service.p95_ms) }}</dd>
            <dt>P99</dt><dd>{{ duration(service.p99_ms) }}</dd>
          </template>
        </dl>
        <template v-if="service">
          <button class="open-service" @click="emit('open', service.service_name)">Open service <span aria-hidden="true">↗</span></button>
          <h3>{{ search ? 'Shown connections' : 'Connections' }} <span>{{ neighbors.length }}</span></h3>
          <p v-if="!neighbors.length">No cross-service calls in this range.</p>
          <button v-for="edge in neighbors" :key="linkKey(edge)" class="related" :class="health(edge)"
            @click="selected = { link: linkKey(edge) }">
            <span>{{ edge.source === service.service_name ? '→' : '←' }}</span>
            {{ edge.source === service.service_name ? edge.target : edge.source }}
            <span class="related-rate">{{ rate(edge.request_count) }}/s</span>
          </button>
        </template>
        <template v-else-if="link">
          <button class="related" @click="selected = { service: link.source }">Caller <b>{{ link.source }}</b></button>
          <button class="related" @click="selected = { service: link.target }">Callee <b>{{ link.target }}</b></button>
        </template>
      </aside>
    </div>

    <footer>
      <span class="healthy"><i class="health"></i>Healthy ≤1%</span>
      <span class="degraded"><i class="health"></i>Degraded &gt;1% to 10%</span>
      <span class="unhealthy"><i class="health"></i>Unhealthy &gt;10%</span>
      <span class="flow-key">{{ links.size ? (paused ? 'Arrows show call direction' : 'Faster flow means more calls/s') : 'No cross-service calls' }}</span>
    </footer>
  </section>
</template>

<style scoped src="../styles/components/ServiceMap.css"></style>
