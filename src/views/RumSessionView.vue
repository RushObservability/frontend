<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import DataTable from '../components/DataTable.vue'
import DeleteConfirmationModal from '../components/DeleteConfirmationModal.vue'
import EmptyState from '../components/EmptyState.vue'
import RumAppLayout from '../components/RumAppLayout.vue'
import RumStackTrace from '../components/RumStackTrace.vue'
import { useApi } from '../composables/useApi'
import { useAuth } from '../composables/useAuth'
import { useModalFocus } from '../composables/useModalFocus'
import type { RumRecord, RumSessionTrace } from '../types'
import {
  activeItemIndex,
  buildInspector,
  filterInspector,
  INSPECTOR_KINDS,
  INSPECTOR_LEVELS,
  type InspectorItem,
  type InspectorKind,
  type InspectorLevel,
} from '../lib/rumInspector'
import { markSessionWatched } from '../lib/rumSessions'
import { formatDurationMs, formatOffset, initialOffset, nsToMs } from '../lib/rumTime'
import { createReplayer, fitScale, FULL_SNAPSHOT, replayEvents, type RrwebEvent, type RrwebReplayer } from '../lib/rrwebPlayer'

const props = defineProps<{ appName: string; sessionId: string }>()
const route = useRoute()
const router = useRouter()
const api = useApi()
const { isAdmin } = useAuth()

const SPEEDS = [1, 2, 4, 8]
const kindLabels: Record<InspectorKind, string> = { event: 'Events', console: 'Console', network: 'Network', trace: 'Traces' }
const levelLabels: Record<InspectorLevel, string> = { info: 'Info', warn: 'Warn', error: 'Error' }
const clockFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })

const events = ref<RumRecord[]>([])
const traces = ref<RumSessionTrace[]>([])
const recording = shallowRef<RrwebEvent[]>([])
const loading = ref(true)
const failed = ref(false)
const playerError = ref('')

const stage = ref<HTMLElement | null>(null)
const replayer = shallowRef<RrwebReplayer | null>(null)
const playing = ref(false)
const speed = ref(1)
const skipInactive = ref(true)
const startMs = ref(0)
const totalMs = ref(0)
const currentMs = ref(0)
const copied = ref(false)
let frame = 0
let recorded: { width: number; height: number } | null = null

// Full window: the replay and timeline cover the page; Esc, focus and scroll lock work like a modal.
const fullWindow = ref(false)
const layoutEl = ref<HTMLElement | null>(null)
const fullButton = ref<HTMLElement | null>(null)
const { handleModalKeydown } = useModalFocus(() => fullWindow.value, layoutEl, () => { fullWindow.value = false }, fullButton)

const kinds = ref(new Set<InspectorKind>(INSPECTOR_KINDS))
const levels = ref(new Set<InspectorLevel>(INSPECTOR_LEVELS))
const expanded = ref<string | null>(null)
const listEl = ref<HTMLElement | null>(null)

const deleteOpen = ref(false)
const deleting = ref(false)
const deleteError = ref<string | null>(null)

const hasReplay = computed(() => recording.value.some(event => event.type === FULL_SNAPSHOT))
const items = computed(() => buildInspector(events.value, traces.value))
const visibleItems = computed(() => filterInspector(items.value, kinds.value, levels.value))
/** Without a replay the timeline starts at the first captured event. */
const timelineStart = computed(() => hasReplay.value ? startMs.value : items.value[0]?.ts ?? 0)
const activeIndex = computed(() => hasReplay.value ? activeItemIndex(visibleItems.value, startMs.value + currentMs.value) : -1)
const markers = computed(() => {
  if (!hasReplay.value || totalMs.value <= 0) return []
  return items.value
    .filter(item => item.level === 'error' && item.kind !== 'trace' || item.label === 'Click' || item.kind === 'event' && item.level === 'warn')
    .map(item => ({ key: item.key, kind: item.level === 'error' ? 'error' : item.level === 'warn' ? 'warn' : 'click', pct: ((item.ts - startMs.value) / totalMs.value) * 100, label: `${item.label}: ${item.text}` }))
    .filter(marker => marker.pct >= 0 && marker.pct <= 100)
})

const facts = computed(() => {
  const first = events.value[0]
  if (!first) return null
  const last = events.value[events.value.length - 1]!
  return {
    user: first.UserId || 'Anonymous',
    started: clockFormat.format(nsToMs(first.Timestamp)),
    duration: formatDurationMs(nsToMs(last.Timestamp) - nsToMs(first.Timestamp)),
    browser: [first.BrowserName, first.BrowserVersion].filter(Boolean).join(' ') || '—',
    os: [first.OsName, first.OsVersion].filter(Boolean).join(' ') || '—',
    device: first.DeviceType || '—',
    screen: first.ScreenWidth ? `${first.ScreenWidth} × ${first.ScreenHeight}` : '—',
    environment: first.Environment || '—',
    version: first.AppVersion || '—',
    pages: new Set(events.value.filter(e => e.EventType === 'pageview').map(e => e.PagePath)).size,
    errors: events.value.filter(e => e.EventType === 'error').length,
  }
})

// ── Loading ──

watch(() => props.sessionId, async (sessionId, _old, onCleanup) => {
  let current = true
  onCleanup(() => { current = false })
  destroyPlayer()
  loading.value = true
  failed.value = false
  playerError.value = ''
  const [sessionRes, tracesRes, replayRes] = await Promise.allSettled([
    api.rumSession(sessionId),
    api.rumSessionTraces(sessionId),
    api.rumReplay(sessionId),
  ])
  if (!current) return
  events.value = sessionRes.status === 'fulfilled' ? sessionRes.value.events ?? [] : []
  traces.value = tracesRes.status === 'fulfilled' ? tracesRes.value.traces ?? [] : []
  recording.value = replayRes.status === 'fulfilled' ? replayEvents(replayRes.value.events) : []
  failed.value = sessionRes.status === 'rejected' && !recording.value.length
  loading.value = false
  if (events.value.length || recording.value.length) markSessionWatched(sessionId)
  if (hasReplay.value) {
    await nextTick()
    await startPlayer()
  }
}, { immediate: true })

// ── Player ──

async function startPlayer() {
  const root = stage.value
  if (!root) return
  try {
    const player = await createReplayer(root, recording.value, { speed: speed.value, skipInactive: skipInactive.value })
    if (stage.value !== root) {
      player.destroy()
      return
    }
    player.on('resize', (dimension) => fit(player, dimension as { width: number; height: number }))
    player.on('finish', () => {
      playing.value = false
      currentMs.value = totalMs.value
    })
    const meta = player.getMetaData()
    startMs.value = meta.startTime
    totalMs.value = meta.totalTime
    replayer.value = player
    seek(initialOffset(route.query, meta.startTime, meta.totalTime))
  } catch {
    playerError.value = 'This recording could not be played.'
  }
}

/** Scale the recorded viewport into the stage; CSSOM writes keep the app's style CSP intact. */
function fit(player: RrwebReplayer, dimension: { width: number; height: number }) {
  recorded = dimension
  const box = stage.value
  if (!box) return
  // In full window the stage stretches to the space left by the controls; in the page it takes the replay's height.
  if (fullWindow.value) box.style.height = ''
  const scale = fitScale(dimension.width, dimension.height, box.clientWidth, fullWindow.value ? box.clientHeight : window.innerHeight * 0.62)
  const left = Math.max(0, (box.clientWidth - dimension.width * scale) / 2)
  const top = fullWindow.value ? Math.max(0, (box.clientHeight - dimension.height * scale) / 2) : 0
  player.wrapper.style.transform = `translate(${left}px, ${top}px) scale(${scale})`
  player.wrapper.style.transformOrigin = 'top left'
  if (!fullWindow.value) box.style.height = `${Math.ceil(dimension.height * scale)}px`
}

function refit() {
  if (replayer.value && recorded) fit(replayer.value, recorded)
}

watch(fullWindow, () => nextTick(refit))
window.addEventListener('resize', refit)
onBeforeUnmount(() => window.removeEventListener('resize', refit))

function tick() {
  const player = replayer.value
  if (!player || !playing.value) return
  currentMs.value = Math.min(totalMs.value, player.getCurrentTime())
  frame = requestAnimationFrame(tick)
}

function play() {
  const player = replayer.value
  if (!player) return
  if (currentMs.value >= totalMs.value) currentMs.value = 0
  player.play(currentMs.value)
  playing.value = true
  frame = requestAnimationFrame(tick)
}

function pause() {
  replayer.value?.pause()
  playing.value = false
  cancelAnimationFrame(frame)
  if (replayer.value) currentMs.value = Math.min(totalMs.value, replayer.value.getCurrentTime())
}

function seek(offset: number) {
  const player = replayer.value
  if (!player) return
  currentMs.value = Math.min(Math.max(0, offset), totalMs.value)
  // rrweb only rebuilds snapshots strictly before the target; earlier targets leave the old page showing.
  const firstSnapshot = recording.value.find(event => event.type === FULL_SNAPSHOT)
  const position = Math.max(currentMs.value, firstSnapshot ? firstSnapshot.timestamp - startMs.value + 1 : 0)
  if (playing.value) player.play(position)
  else player.pause(position)
}

function setSpeed(value: number) {
  speed.value = value
  replayer.value?.setConfig({ speed: value })
}

watch(skipInactive, value => replayer.value?.setConfig({ skipInactive: value }))

function destroyPlayer() {
  cancelAnimationFrame(frame)
  playing.value = false
  replayer.value?.destroy()
  replayer.value = null
  if (stage.value) stage.value.replaceChildren()
}

onBeforeUnmount(destroyPlayer)

// A link to another moment of the same session moves the playhead.
watch(() => [route.query.t, route.query.at], () => {
  if (replayer.value) seek(initialOffset(route.query, startMs.value, totalMs.value))
})

async function copyLink() {
  const href = router.resolve({ name: 'rum-session', params: { appName: props.appName, sessionId: props.sessionId }, query: { t: String(Math.round(currentMs.value)) } }).href
  try {
    await navigator.clipboard.writeText(new URL(href, window.location.origin).toString())
    copied.value = true
    setTimeout(() => { copied.value = false }, 1500)
  } catch { /* clipboard unavailable */ }
}

// ── Inspector ──

function toggle<T>(set: Set<T>, value: T): Set<T> {
  const next = new Set(set)
  if (next.has(value)) next.delete(value)
  else next.add(value)
  return next
}

function selectItem(item: InspectorItem) {
  if (item.stack) expanded.value = expanded.value === item.key ? null : item.key
  if (hasReplay.value) seek(item.ts - startMs.value)
}

function itemOffset(item: InspectorItem): string {
  return formatOffset(item.ts - timelineStart.value)
}

watch(activeIndex, index => {
  if (!playing.value || index < 0) return
  listEl.value?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.scrollIntoView({ block: 'nearest' })
})

// ── Delete ──

async function deleteReplay() {
  deleting.value = true
  deleteError.value = null
  try {
    await api.deleteRumReplay(props.sessionId)
    destroyPlayer()
    recording.value = []
    deleteOpen.value = false
  } catch {
    deleteError.value = 'The replay could not be deleted.'
  } finally {
    deleting.value = false
  }
}
</script>

<template>
  <RumAppLayout :app-name="appName">
    <section class="rum-section" aria-labelledby="rum-session-title">
      <header class="rum-section-head">
        <div>
          <h2 id="rum-session-title">Session <span class="rum-mono rum-id">{{ sessionId }}</span></h2>
          <p v-if="facts">{{ facts.user }} · {{ facts.started }} · {{ facts.duration }} · {{ facts.pages }} pages · {{ facts.errors }} errors · {{ traces.length }} backend traces</p>
        </div>
        <div class="rum-actions">
          <RouterLink class="rum-btn" :to="{ name: 'rum-sessions', params: { appName } }">All sessions</RouterLink>
          <button v-if="isAdmin && hasReplay" type="button" class="rum-btn rum-btn-danger" @click="deleteOpen = true">Delete replay</button>
        </div>
      </header>

      <EmptyState v-if="loading" title="Loading session…" tone="loading" compact />
      <EmptyState v-else-if="failed" title="Could not load this session" tone="error" compact />

      <div
        v-else
        ref="layoutEl"
        class="rum-session-layout"
        :class="{ 'is-full': fullWindow }"
        :role="fullWindow ? 'dialog' : undefined"
        :aria-modal="fullWindow ? 'true' : undefined"
        :aria-label="fullWindow ? 'Session replay, full window' : undefined"
        tabindex="-1"
        @keydown="fullWindow && handleModalKeydown($event)"
      >
        <div class="rum-player-col">
          <div class="rum-panel rum-player">
            <template v-if="hasReplay">
              <div ref="stage" class="rum-stage" aria-label="Session replay"></div>
              <p v-if="playerError" class="rum-note rum-error-text" role="alert">{{ playerError }}</p>
              <div class="rum-controls">
                <button type="button" class="rum-btn rum-play" :disabled="!replayer" :aria-label="playing ? 'Pause' : 'Play'" @click="playing ? pause() : play()">{{ playing ? 'Pause' : 'Play' }}</button>
                <span class="rum-mono rum-clock">{{ formatOffset(currentMs) }} / {{ formatOffset(totalMs) }}</span>
                <div class="rum-scrubber">
                  <input
                    type="range"
                    min="0"
                    :max="totalMs"
                    step="100"
                    :value="currentMs"
                    :disabled="!replayer"
                    aria-label="Playback position"
                    :aria-valuetext="formatOffset(currentMs)"
                    @input="seek(Number(($event.target as HTMLInputElement).value))"
                  />
                  <span
                    v-for="marker in markers"
                    :key="marker.key"
                    class="rum-marker"
                    :class="`rum-marker-${marker.kind}`"
                    :style="{ left: marker.pct + '%' }"
                    :title="marker.label"
                    aria-hidden="true"
                  ></span>
                </div>
                <div class="rum-segmented" role="group" aria-label="Playback speed">
                  <button v-for="value in SPEEDS" :key="value" type="button" :aria-pressed="speed === value" @click="setSpeed(value)">{{ value }}×</button>
                </div>
                <label class="rum-check"><input v-model="skipInactive" type="checkbox" /> Skip inactivity</label>
                <button type="button" class="rum-btn" :disabled="!replayer" @click="copyLink">{{ copied ? 'Copied' : 'Copy link at current time' }}</button>
                <button ref="fullButton" type="button" class="rum-btn" @click="fullWindow = !fullWindow">{{ fullWindow ? 'Exit full window' : 'Full window' }}</button>
              </div>
            </template>
            <EmptyState
              v-else
              title="No replay for this session"
              description="Replay is recorded only when the SDK runs with trackSessionReplay and the session is sampled in, and recordings expire after the replay retention period. The timeline lists everything else that was captured."
              compact
            />
          </div>

          <div v-if="facts && !fullWindow" class="rum-panel">
            <DataTable class="rum-facts" bare>
              <caption class="sr-only">Session environment</caption>
              <tbody>
                <tr><th scope="row">Browser</th><td>{{ facts.browser }}</td><th scope="row">OS</th><td>{{ facts.os }}</td></tr>
                <tr><th scope="row">Device</th><td>{{ facts.device }}</td><th scope="row">Screen</th><td class="rum-mono">{{ facts.screen }}</td></tr>
                <tr><th scope="row">Environment</th><td>{{ facts.environment }}</td><th scope="row">App version</th><td class="rum-mono">{{ facts.version }}</td></tr>
              </tbody>
            </DataTable>
          </div>
        </div>

        <aside class="rum-panel rum-inspector" aria-label="Session timeline">
          <div class="rum-inspector-filters">
            <div class="rum-segmented" role="group" aria-label="Show kinds">
              <button v-for="kind in INSPECTOR_KINDS" :key="kind" type="button" :aria-pressed="kinds.has(kind)" @click="kinds = toggle(kinds, kind)">{{ kindLabels[kind] }}</button>
            </div>
            <div class="rum-segmented" role="group" aria-label="Show levels">
              <button v-for="level in INSPECTOR_LEVELS" :key="level" type="button" :aria-pressed="levels.has(level)" @click="levels = toggle(levels, level)">{{ levelLabels[level] }}</button>
            </div>
          </div>
          <ol ref="listEl" class="rum-inspector-list">
            <li
              v-for="(item, index) in visibleItems"
              :key="item.key"
              :data-index="index"
              class="rum-inspector-item"
              :class="[`rum-level-${item.level}`, { 'is-active': index === activeIndex, 'is-future': hasReplay && index > activeIndex }]"
            >
              <button type="button" class="rum-inspector-row" :aria-current="index === activeIndex ? 'time' : undefined" :aria-expanded="item.stack ? expanded === item.key : undefined" @click="selectItem(item)">
                <span class="rum-mono rum-inspector-time">{{ itemOffset(item) }}</span>
                <span class="rum-inspector-kind">{{ item.label }}</span>
                <span class="rum-inspector-text" :title="item.text">{{ item.text || '—' }}</span>
                <span v-if="item.detail" class="rum-inspector-detail">{{ item.detail }}</span>
              </button>
              <RouterLink v-if="item.traceId" class="rum-inspector-trace" :to="{ name: 'trace', params: { traceId: item.traceId } }">Trace</RouterLink>
              <RumStackTrace v-if="expanded === item.key && item.stack" class="rum-inspector-stack" :type="item.label" :message="item.text" :stack="item.stack" />
            </li>
          </ol>
          <EmptyState v-if="!visibleItems.length" :title="items.length ? 'Nothing matches these filters' : 'No events captured'" compact />
        </aside>
      </div>
    </section>

    <DeleteConfirmationModal
      :open="deleteOpen"
      title="Delete this replay?"
      description="The recording is removed for everyone. Session events, errors and traces stay."
      :busy="deleting"
      :error="deleteError"
      @cancel="deleteOpen = false"
      @confirm="deleteReplay"
    />
  </RumAppLayout>
</template>

<style src="../styles/views/RumPages.css"></style>
