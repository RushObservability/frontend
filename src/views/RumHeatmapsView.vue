<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import EmptyState from '../components/EmptyState.vue'
import RumAppLayout from '../components/RumAppLayout.vue'
import TimePicker from '../components/TimePicker.vue'
import { useApi } from '../composables/useApi'
import { useRumTimeRange } from '../composables/useRumTimeRange'
import { useTenant } from '../composables/useTenant'
import type { RumHeatmap } from '../types'
import { heatmapDots, scrollDepthRows, viewportRange } from '../lib/rumHeatmap'
import { nsToMs } from '../lib/rumTime'
import { createReplayer, FULL_SNAPSHOT, replayEvents, type RrwebReplayer } from '../lib/rrwebPlayer'

const props = defineProps<{ appName: string }>()
const route = useRoute()
const router = useRouter()
const api = useApi()
const { activeTenant } = useTenant()
const { minutes, timeRange } = useRumTimeRange()

/** Tallest page drawn; very long pages are cut here to bound canvas memory. */
const MAX_PAGE_HEIGHT = 12_000
const percentFormat = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 0 })

const pages = ref<string[] | null>(null)
const page = computed(() => typeof route.query.page === 'string' ? route.query.page : pages.value?.[0] ?? '')
const mode = ref<'clicks' | 'rage_clicks'>('clicks')
const heatmap = ref<RumHeatmap | null>(null)
const heatmapFailed = ref(false)
const background = ref<'idle' | 'loading' | 'none' | 'ready' | 'error'>('idle')
const sessionId = ref('')
const viewport = ref<{ viewport_min: number; viewport_max: number } | null>(null)

const frameEl = ref<HTMLElement | null>(null)
const canvasEl = ref<HTMLCanvasElement | null>(null)
const replayer = shallowRef<RrwebReplayer | null>(null)
const geometry = ref<{ width: number; height: number; scale: number } | null>(null)

const points = computed(() => heatmap.value?.[mode.value] ?? [])
const scrollRows = computed(() => scrollDepthRows(heatmap.value?.scroll ?? []))
const hasData = computed(() => !!heatmap.value && (heatmap.value.clicks?.length || heatmap.value.rage_clicks?.length || heatmap.value.scroll?.length))

function selectPage(value: string) {
  void router.replace({ query: { ...route.query, page: value || undefined } })
}

watch([() => props.appName, activeTenant, timeRange], async (_value, _old, onCleanup) => {
  let current = true
  onCleanup(() => { current = false })
  // A URL-selected page can load immediately. The default belongs to this window's breakdown.
  pages.value = null
  try {
    const res = await api.rumBreakdown({
      app_name: props.appName,
      time_range: timeRange.value,
      filters: [{ field: 'AppName', op: '=', value: props.appName }],
      dimension: 'path',
      limit: 50,
    })
    if (current) pages.value = (res.rows ?? []).map(row => row.value).filter(Boolean)
  } catch {
    if (current) pages.value = []
  }
}, { immediate: true })

watch([page, timeRange, activeTenant, () => props.appName], async ([pagePath], _old, onCleanup) => {
  let current = true
  onCleanup(() => { current = false })
  destroyReplayer()
  heatmap.value = null
  heatmapFailed.value = false
  background.value = 'idle'
  sessionId.value = ''
  viewport.value = null
  if (!pagePath) return
  let requested = false
  const loadHeatmap = (range: ReturnType<typeof viewportRange>) => {
    if (!current || requested) return
    requested = true
    viewport.value = range
    api.rumHeatmap({ app_name: props.appName, page_path: pagePath, time_range: timeRange.value, ...range })
      .then(res => { if (current) heatmap.value = res })
      .catch(() => { if (current) heatmapFailed.value = true })
  }

  background.value = 'loading'
  try {
    const list = await api.rumSessions({
      app_name: props.appName,
      time_range: timeRange.value,
      filters: [{ field: 'AppName', op: '=', value: props.appName }, { field: 'PagePath', op: '=', value: pagePath }],
      has_replay: true,
      sort: 'recent',
      limit: 1,
    })
    const id = list.sessions?.[0]?.session_id
    if (!current) return
    if (!id) {
      background.value = 'none'
      loadHeatmap(null)
      return
    }
    const [replay, session] = await Promise.all([api.rumReplay(id), api.rumSession(id)])
    const events = replayEvents(replay.events)
    if (!current) return
    if (!events.some(event => event.type === FULL_SNAPSHOT)) {
      background.value = 'none'
      loadHeatmap(null)
      return
    }
    // Only clicks made at roughly this width line up with this background.
    loadHeatmap(viewportRange(events))
    sessionId.value = id
    background.value = 'ready'
    await nextTick()
    const pageview = (session.events ?? []).find(event => event.EventType === 'pageview' && event.PagePath === pagePath)
    await renderBackground(events, pageview ? nsToMs(pageview.Timestamp) : 0, () => current)
  } catch {
    if (!current) return
    background.value = 'error'
    loadHeatmap(null)
  }
}, { immediate: true })

/** Pause a replay just after the page view and stretch its frame to the full page height. */
async function renderBackground(events: ReturnType<typeof replayEvents>, pageviewMs: number, isCurrent: () => boolean) {
  const root = frameEl.value
  if (!root) return
  const player = await createReplayer(root, events)
  if (frameEl.value !== root || !isCurrent()) {
    player.destroy()
    return
  }
  replayer.value = player
  const meta = player.getMetaData()
  const offset = pageviewMs ? Math.min(Math.max(0, pageviewMs - meta.startTime + 1000), meta.totalTime) : 0
  player.pause(offset)
  // rrweb sizes the frame on its first resize event; wait for it before measuring.
  await new Promise(resolve => setTimeout(resolve, 50))
  if (replayer.value !== player) return
  const doc = player.iframe.contentDocument
  const width = Number(player.iframe.getAttribute('width')) || doc?.documentElement.clientWidth || 1280
  const height = Math.min(MAX_PAGE_HEIGHT, Math.max(Number(player.iframe.getAttribute('height')) || 0, doc?.documentElement.scrollHeight ?? 0))
  player.iframe.setAttribute('height', String(height))
  const scale = Math.min(1, root.parentElement!.clientWidth / width)
  player.wrapper.style.transform = `scale(${scale})`
  player.wrapper.style.transformOrigin = 'top left'
  root.style.width = `${Math.ceil(width * scale)}px`
  root.style.height = `${Math.ceil(height * scale)}px`
  geometry.value = { width, height, scale }
}

function draw() {
  const canvas = canvasEl.value
  const box = geometry.value
  if (!canvas || !box) return
  canvas.width = Math.ceil(box.width * box.scale)
  canvas.height = Math.ceil(box.height * box.scale)
  const context = canvas.getContext('2d')
  if (!context) return
  context.clearRect(0, 0, canvas.width, canvas.height)
  const color = getComputedStyle(canvas).getPropertyValue(mode.value === 'rage_clicks' ? '--error' : '--accent').trim() || '#3b82f6'
  context.fillStyle = color
  for (const dot of heatmapDots(points.value, box.width, box.height, box.scale)) {
    context.globalAlpha = 0.2 + 0.6 * dot.intensity
    context.beginPath()
    context.arc(dot.x, dot.y, dot.radius, 0, Math.PI * 2)
    context.fill()
  }
}

watch([points, geometry], () => nextTick(draw))

function destroyReplayer() {
  replayer.value?.destroy()
  replayer.value = null
  geometry.value = null
  frameEl.value?.replaceChildren()
}

onBeforeUnmount(destroyReplayer)
</script>

<template>
  <RumAppLayout :app-name="appName">
    <template #controls>
      <TimePicker v-model="minutes" />
    </template>

    <section class="rum-section" aria-labelledby="rum-heatmaps-title">
      <header class="rum-section-head">
        <div>
          <h2 id="rum-heatmaps-title">Heatmaps</h2>
          <p>Where people click and how far they scroll, drawn over a recent replay of the page.</p>
        </div>
      </header>

      <div class="rum-toolbar">
        <label class="rum-field">
          <span>Page</span>
          <select class="rum-input rum-input-wide" :value="page" :disabled="!pages?.length" @change="selectPage(($event.target as HTMLSelectElement).value)">
            <option v-if="page && !pages?.includes(page)" :value="page">{{ page }}</option>
            <option v-for="path in pages" :key="path" :value="path">{{ path }}</option>
          </select>
        </label>
        <div class="rum-segmented" role="group" aria-label="Heatmap layer">
          <button type="button" :aria-pressed="mode === 'clicks'" @click="mode = 'clicks'">Clicks</button>
          <button type="button" :aria-pressed="mode === 'rage_clicks'" @click="mode = 'rage_clicks'">Rage clicks</button>
        </div>
        <RouterLink v-if="sessionId" class="rum-btn" :to="{ name: 'rum-session', params: { appName, sessionId } }">Open background session</RouterLink>
      </div>

      <EmptyState v-if="!page && !pages" title="Loading pages…" tone="loading" compact />
      <EmptyState v-else-if="!page" title="No pages in this period" description="Page views appear once the SDK runs with trackPageViews." compact />
      <template v-else>
        <EmptyState v-if="heatmapFailed" title="Could not load heatmap data" tone="error" compact />
        <EmptyState
          v-else-if="heatmap && !hasData"
          title="No heatmap data for this page"
          description="Clicks and scroll depth are collected when the SDK runs with trackHeatmaps: true (scroll depth also needs trackPageViews)."
          compact
        />

        <div class="rum-grid-2">
          <div class="rum-panel">
            <div class="rum-panel-head">
              <h3 class="rum-panel-title">{{ mode === 'clicks' ? 'Clicks' : 'Rage clicks' }}</h3>
              <span class="rum-note">{{ points.length }} spots<template v-if="viewport"> · {{ viewport.viewport_min }}–{{ viewport.viewport_max }} px viewports</template></span>
            </div>
            <EmptyState v-if="background === 'loading'" title="Loading page snapshot…" tone="loading" compact />
            <EmptyState v-else-if="background === 'error'" title="Could not load the page snapshot" tone="error" compact />
            <EmptyState
              v-else-if="background === 'none'"
              title="No replay of this page to draw on"
              description="The background comes from a recent session replay of this page. Enable trackSessionReplay in the SDK to get one."
              compact
            />
            <div v-show="background === 'ready'" class="rum-heatmap-stage">
              <div ref="frameEl" class="rum-heatmap-frame" aria-hidden="true"></div>
              <canvas ref="canvasEl" class="rum-heatmap-canvas" role="img" :aria-label="`${points.length} ${mode === 'clicks' ? 'click' : 'rage click'} spots on ${page}`"></canvas>
            </div>
          </div>

          <div class="rum-panel">
            <div class="rum-panel-head">
              <h3 class="rum-panel-title">Scroll depth</h3>
              <span class="rum-note">Sessions reaching each depth</span>
            </div>
            <div v-if="scrollRows.length" class="rum-panel-body rum-bars">
              <div v-for="row in scrollRows" :key="row.depth" class="rum-bar-row">
                <span class="rum-mono">{{ row.depth }}%</span>
                <div class="rum-bar-track" role="meter" :aria-label="`Reached ${row.depth}%`" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="Math.round(row.share * 100)">
                  <div class="rum-bar-fill" :style="{ width: row.share * 100 + '%' }"></div>
                </div>
                <span class="rum-num">{{ percentFormat.format(row.share) }} · {{ row.sessions }}</span>
              </div>
            </div>
            <EmptyState v-else title="No scroll data" compact />
          </div>
        </div>
      </template>
    </section>
  </RumAppLayout>
</template>

<style src="../styles/views/RumPages.css"></style>
