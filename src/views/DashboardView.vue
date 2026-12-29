<script setup lang="ts">
import { ref, nextTick, onMounted, onUnmounted, computed, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useApi } from '../composables/useApi'
import { useAuth } from '../composables/useAuth'
import { useWidgetData } from '../composables/useWidgetData'
import { referencedVars, substitute } from '../composables/useVarSubst'
import { provideChartHover } from '../composables/useChartHover'
import type { DashboardWithWidgets, Widget, WidgetData, DeployMarker, DashboardVariable, NotebookCellDraft, TimeDomain } from '../types'
import { VAR_ALL } from '../types'
import WidgetWrapper from '../components/widgets/WidgetWrapper.vue'
import WidgetEditor from '../components/widgets/WidgetEditor.vue'
import AddToNotebookDialog from '../components/notebook/AddToNotebookDialog.vue'
import VariableEditor from '../components/widgets/VariableEditor.vue'
import DashboardHistory from '../components/widgets/DashboardHistory.vue'
import TimePicker from '../components/TimePicker.vue'
import { usePollingTask } from '../composables/usePollingTask'
import { formatPanelRange, formatPanelSource } from '../components/panels/panelPresentation'
import type { PieStyle, PieCalculation, PieSort } from '../lib/pie'
import { useTimeRangePreference } from '../composables/useTimeRangePreference'
import { dashboardRefreshOptions, dashboardViewDefaults, dashboardExactRange, type DashboardRange } from '../lib/dashboardDefaults'
import { useDashboardTv } from '../composables/useDashboardTv'

const props = defineProps<{ id: string }>()

const api = useApi()
const defaultsApi = useApi()
const { canWrite, isGuest } = useAuth()
const router = useRouter()
const route = useRoute()
const { active: tvMode, fullscreen, enter: enterTv, exit: exitTv, requestFullscreen } = useDashboardTv()
const { fetchWidgetData } = useWidgetData()

// Share a single crosshair time across every widget on this dashboard, so
// hovering one chart draws an aligned vertical line on all the others.
provideChartHover()

const dashboard = ref<DashboardWithWidgets | null>(null)
const widgetDataMap = ref<Record<string, WidgetData>>({})
const widgetLoadingMap = ref<Record<string, boolean>>({})
const widgetErrorMap = ref<Record<string, string | null>>({})
const editMode = ref(false)
// URL overrides win over saved dashboard defaults, which win over the user preference.
const dashMinutes = useTimeRangePreference()
const loadingDashboard = ref(true)
let disposed = false
const exactRange = ref(dashboardExactRange(route.query))
const invalidRange = ref(!exactRange.value && ('from' in route.query || 'to' in route.query))
const savingDefaults = ref(false)
const defaultsSaved = ref(false)
const showAddWidget = ref(false)
const showVarEditor = ref(false)
const showHistory = ref(false)
const editingWidget = ref<Widget | null>(null)
const savingWidget = ref(false)
const widgetSaveError = ref<string | null>(null)
const deploys = ref<DeployMarker[]>([])
const lastRefreshedAt = ref<Date | null>(null)
const tvGridRows = computed(() => Math.max(1, ...(dashboard.value?.widgets || []).map(widget =>
  widget.position.row + widget.position.row_span - 1,
)))

watch(tvMode, enabled => {
  if (!enabled) return
  editMode.value = false
  showAddWidget.value = false
  showVarEditor.value = false
  showHistory.value = false
})

// ── Template variables ──
const variables = computed<DashboardVariable[]>(() => dashboard.value?.variables || [])
const varValues = ref<Record<string, string>>({})       // name → selected value (VAR_ALL = "All")
const varOptions = ref<Record<string, string[]>>({})     // name → dropdown options (query/static)

function varLabel(v: DashboardVariable): string { return v.label || v.name }
function titleFor(w: Widget): string { return substitute(w.title, varValues.value) }

// ── Add to notebook ──
const notebookDraft = ref<NotebookCellDraft | null>(null)
function addToNotebook(widget: Widget) {
  const to = new Date()
  notebookDraft.value = {
    cell_type: 'panel',
    title: titleFor(widget).slice(0, 120),
    query_config: { ...widget.query_config } as unknown as Record<string, unknown>,
    // The notebook resolves $variables with the values selected here.
    display_config: { ...widget.display_config, widget_type: widget.widget_type, variables: { ...varValues.value } },
    from: exactRange.value?.from ?? new Date(to.getTime() - dashMinutes.value * 60_000).toISOString(),
    to: exactRange.value?.to ?? to.toISOString(),
  }
}
const panelRangeLabel = computed(() => {
  const range = exactRange.value
  if (!range) return formatPanelRange(dashMinutes.value)
  const seconds = Math.round((Date.parse(range.to) - Date.parse(range.from)) / 1000)
  if (seconds < 60) return `${seconds}s`
  if (seconds % 60) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
  return formatPanelRange(seconds / 60)
})

function panelSourceLabel(widget: Widget): string {
  return formatPanelSource(widget.query_config)
}

// Initialise selected values from the URL (?var-<name>=) or the variable's default.
function initVarValues() {
  const next: Record<string, string> = {}
  for (const v of variables.value) {
    const fromUrl = route.query[`var-${v.name}`]
    if (typeof fromUrl === 'string' && fromUrl.length) {
      next[v.name] = fromUrl
    } else if (v.default) {
      next[v.name] = v.default
    } else if (v.include_all) {
      next[v.name] = VAR_ALL
    } else {
      next[v.name] = (varOptions.value[v.name] || [])[0] || ''
    }
  }
  varValues.value = next
}

// Load dropdown options for query/static variables.
async function loadVarOptions() {
  const opts: Record<string, string[]> = {}
  await Promise.all(variables.value.map(async v => {
    if (v.type === 'static') {
      opts[v.name] = v.options || []
    } else if (v.type === 'query' && v.field) {
      try { opts[v.name] = await api.suggestValues(v.field) } catch { opts[v.name] = [] }
    }
  }))
  varOptions.value = opts
}

// An absolute selection pauses the rolling window without overwriting its defaults.
function setWindow(range: DashboardRange | null, minutes = dashMinutes.value) {
  invalidRange.value = !!range && !dashboardExactRange(range)
  exactRange.value = range
  if (invalidRange.value) {
    refreshLoop.stop()
    deferredPanels?.disconnect()
    widgetRefreshController?.abort()
    return
  }
  if (!range) dashMinutes.value = minutes
  defaultsSaved.value = false
  router.replace({ query: { ...route.query, t: String(dashMinutes.value), from: range?.from, to: range?.to }, hash: route.hash })
  setRefresh(refreshInterval.value, false)
  loadAllWidgetData()
}

function zoomDashboard({ from, to }: TimeDomain) {
  const start = Math.floor(from) * 1000
  const end = Math.ceil(to) * 1000
  if (end <= start) return
  setWindow({ from: new Date(start).toISOString(), to: new Date(end).toISOString() })
}

function onVarChange(name: string, value: string) {
  if (varValues.value[name] === value) return
  varValues.value = { ...varValues.value, [name]: value }
  // Reflect in the URL for shareable links.
  const q = { ...route.query, [`var-${name}`]: value }
  router.replace({ query: q })
  void refreshAllWidgetData(false, undefined, name)
}

const refreshOptions = dashboardRefreshOptions
const refreshInterval = ref(0)
const refreshLoop = usePollingTask({ category: 'dashboard', intervalMs: 1_000, run: ({ signal }) => refreshAllWidgetData(true, signal) })
let widgetRefreshRequest: Promise<void> | null = null
let widgetRefreshController: AbortController | null = null
let widgetRefreshContext: WidgetRefreshContext | undefined
let widgetRefreshGeneration = 0
let widgetRefreshScope = ''
const widgetRequests = new Map<string, AbortController>()
interface WidgetRefreshContext { generation: number; variables: Record<string, string>; minutes: number; range: DashboardRange | null }

const isAutoRefreshing = computed(() => !invalidRange.value && !exactRange.value && refreshInterval.value > 0)
const refreshLabel = computed(() => {
  if (!lastRefreshedAt.value) return 'Waiting for data'
  return `Updated ${lastRefreshedAt.value.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
})

function visibilityLabel(value: string): string {
  if (value === 'private') return 'Private'
  if (value === 'global') return 'Global'
  return 'Team'
}

// ═══ Share link ═══
const shareCopied = ref(false)

async function shareLink() {
  const url = new URL(window.location.href)
  url.searchParams.set('t', String(dashMinutes.value))
  url.searchParams.set('refresh', String(refreshInterval.value))
  try {
    await navigator.clipboard.writeText(url.toString())
    shareCopied.value = true
    setTimeout(() => { shareCopied.value = false }, 2000)
  } catch { /* fallback: ignore */ }
}

// ═══ Drag-and-drop ═══
const gridRef = ref<HTMLElement | null>(null)
const draggingWidgetId = ref<string | null>(null)
const dragGhost = ref<{ col: number; row: number; colSpan: number; rowSpan: number } | null>(null)
const resizingWidgetId = ref<string | null>(null)
const resizeGhost = ref<{ col: number; row: number; colSpan: number; rowSpan: number } | null>(null)

function getGridMetrics() {
  const el = gridRef.value
  if (!el) return null
  const rect = el.getBoundingClientRect()
  const gap = 12 // var(--sp-3) = 12px
  const cols = 12
  const colWidth = (rect.width - gap * (cols - 1)) / cols
  const rowHeight = 80
  return { rect, gap, cols, colWidth, rowHeight }
}

function onDragStart(widget: Widget, e: PointerEvent) {
  const metrics = getGridMetrics()
  if (!metrics) return
  draggingWidgetId.value = widget.id
  const pos = widget.position
  dragGhost.value = { col: pos.col, row: pos.row, colSpan: pos.col_span, rowSpan: pos.row_span }
  const startX = e.clientX
  const startY = e.clientY
  const startCol = pos.col
  const startRow = pos.row

  function onMove(ev: PointerEvent) {
    const m = getGridMetrics()
    if (!m || !dragGhost.value) return
    const dx = ev.clientX - startX
    const dy = ev.clientY - startY
    const dCol = Math.round(dx / (m.colWidth + m.gap))
    const dRow = Math.round(dy / (m.rowHeight + m.gap))
    const newCol = Math.max(1, Math.min(m.cols - pos.col_span + 1, startCol + dCol))
    const newRow = Math.max(1, startRow + dRow)
    dragGhost.value.col = newCol
    dragGhost.value.row = newRow
  }

  function onUp() {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    if (dragGhost.value && dashboard.value) {
      const w = dashboard.value.widgets.find(w => w.id === widget.id)
      if (w && (w.position.col !== dragGhost.value.col || w.position.row !== dragGhost.value.row)) {
        w.position.col = dragGhost.value.col
        w.position.row = dragGhost.value.row
        api.updateWidget(props.id, widget.id, {
          title: w.title,
          widget_type: w.widget_type,
          query_config: w.query_config,
          position: w.position,
        })
      }
    }
    draggingWidgetId.value = null
    dragGhost.value = null
  }

  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
}

function onResizeStart(widget: Widget, e: PointerEvent) {
  const metrics = getGridMetrics()
  if (!metrics) return
  resizingWidgetId.value = widget.id
  const pos = widget.position
  resizeGhost.value = { col: pos.col, row: pos.row, colSpan: pos.col_span, rowSpan: pos.row_span }
  const startX = e.clientX
  const startY = e.clientY
  const startColSpan = pos.col_span
  const startRowSpan = pos.row_span

  function onMove(ev: PointerEvent) {
    const m = getGridMetrics()
    if (!m || !resizeGhost.value) return
    const dx = ev.clientX - startX
    const dy = ev.clientY - startY
    const dCol = Math.round(dx / (m.colWidth + m.gap))
    const dRow = Math.round(dy / (m.rowHeight + m.gap))
    const newColSpan = Math.max(1, Math.min(m.cols - pos.col + 1, startColSpan + dCol))
    const newRowSpan = Math.max(1, startRowSpan + dRow)
    resizeGhost.value.colSpan = newColSpan
    resizeGhost.value.rowSpan = newRowSpan
  }

  function onUp() {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    if (resizeGhost.value && dashboard.value) {
      const w = dashboard.value.widgets.find(w => w.id === widget.id)
      if (w && (w.position.col_span !== resizeGhost.value.colSpan || w.position.row_span !== resizeGhost.value.rowSpan)) {
        w.position.col_span = resizeGhost.value.colSpan
        w.position.row_span = resizeGhost.value.rowSpan
        api.updateWidget(props.id, widget.id, {
          title: w.title,
          widget_type: w.widget_type,
          query_config: w.query_config,
          position: w.position,
        })
      }
    }
    resizingWidgetId.value = null
    resizeGhost.value = null
  }

  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
}

function ghostStyle(g: { col: number; row: number; colSpan: number; rowSpan: number }) {
  return {
    gridColumn: `${g.col} / span ${g.colSpan}`,
    gridRow: `${g.row} / span ${g.rowSpan}`,
  }
}

onMounted(async () => {
  await loadDashboard()
})

onUnmounted(() => {
  disposed = true
  widgetRefreshGeneration++
  deferredPanels?.disconnect()
  widgetRefreshController?.abort()
  refreshLoop.stop()
})

async function loadDashboard() {
  loadingDashboard.value = true
  refreshLoop.stop()
  try {
    dashboard.value = await api.getDashboard(props.id)
    const defaults = dashboardViewDefaults(dashboard.value.defaults, route.query, dashMinutes.value)
    dashMinutes.value = defaults.time_range_minutes
    refreshInterval.value = defaults.refresh_interval_secs
    await loadVarOptions()
    initVarValues()
    await loadAllWidgetData()
    if (!disposed) setRefresh(refreshInterval.value, false)
  } catch {
    // error in api.error
  } finally {
    loadingDashboard.value = false
  }
}

watch(() => dashboard.value?.widgets.some(widget => widget.widget_type === 'timeseries'), async needed => {
  if (!needed) return
  try {
    const res = await api.listDeploys()
    deploys.value = res.deploys
  } catch {
    // non-critical
  }
})

async function loadAllWidgetData() {
  await nextTick() // Measure the new grid after loading or restoring a dashboard.
  await refreshAllWidgetData(false)
}

let deferredPanels: IntersectionObserver | undefined
const deferred = new Map<Element, Widget>()

// Use one window for the whole refresh, including panels reached later by scrolling.
function panelsInView(widgets: Widget[], context: WidgetRefreshContext, signal: AbortSignal, needed?: Set<Widget>) {
  deferredPanels?.disconnect()
  deferredPanels = undefined
  deferred.clear()
  if (tvMode.value || !gridRef.value || typeof IntersectionObserver === 'undefined') {
    return needed ? widgets.filter(widget => needed.has(widget)) : widgets
  }

  const margin = 250
  const cells = gridRef.value.querySelectorAll<HTMLElement>(':scope > .widget-cell')
  const visible = widgets.filter((widget, i) => {
    if (needed && !needed.has(widget)) return false
    const cell = cells[i]
    if (!cell || cell.querySelector('dialog[open]')) return true
    const rect = cell.getBoundingClientRect()
    if (rect.bottom >= -margin && rect.top <= window.innerHeight + margin) return true
    deferred.set(cell, widget)
    return false
  })
  if (deferred.size) {
    deferredPanels = new IntersectionObserver((entries, observer) => {
      if (disposed || observer !== deferredPanels || signal.aborted || context.generation !== widgetRefreshGeneration || invalidRange.value) return
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        observer.unobserve(entry.target)
        const widget = deferred.get(entry.target)
        deferred.delete(entry.target)
        if (widget && dashboard.value?.widgets.includes(widget)) loadSingleWidget(widget, false, signal, context)
      }
    }, { rootMargin: `${margin}px 0px` })
    for (const cell of deferred.keys()) deferredPanels.observe(cell)
  }
  return visible
}

async function refreshAllWidgetData(rethrow: boolean, signal?: AbortSignal, changedVariable?: string) {
  if (!dashboard.value || disposed || signal?.aborted || invalidRange.value) return
  const widgets = [...dashboard.value.widgets]
  const variables = { ...varValues.value }
  const minutes = dashMinutes.value
  const range = exactRange.value
  const scope = JSON.stringify([dashboard.value.id, range, widgets.map(w => [w.id, w.widget_type, w.query_config]), variables, minutes])
  // Keep the current window and unrelated in-flight reads. Unseen panels still load on scroll.
  if (changedVariable && widgetRefreshContext && widgetRefreshController && !widgetRefreshController.signal.aborted) {
    const context = widgetRefreshContext
    const currentSignal = widgetRefreshController.signal
    context.variables = variables
    widgetRefreshScope = scope
    const needed = new Set(deferred.values())
    for (const widget of widgets) {
      if (!referencedVars(JSON.stringify(widget.query_config)).includes(changedVariable)) continue
      widgetRequests.get(widget.id)?.abort()
      delete widgetDataMap.value[widget.id]
      needed.add(widget)
    }
    const visible = panelsInView(widgets, context, currentSignal, needed)
    await Promise.all(visible.map(widget => loadSingleWidget(widget, false, currentSignal, context)))
    return
  }
  if (widgetRefreshRequest && widgetRefreshScope === scope && !widgetRefreshController?.signal.aborted) return widgetRefreshRequest
  widgetRefreshController?.abort()
  const controller = new AbortController()
  const now = Date.now()
  const context = { generation: ++widgetRefreshGeneration, variables, minutes, range: range ?? {
    from: new Date(now - minutes * 60_000).toISOString(), to: new Date(now).toISOString(),
  } }
  const onAbort = () => controller.abort(signal?.reason)
  signal?.addEventListener('abort', onAbort, { once: true })
  if (widgetRefreshScope !== scope) {
    widgetDataMap.value = {}
    lastRefreshedAt.value = null
  }
  widgetRefreshScope = scope
  widgetRefreshController = controller
  widgetRefreshContext = context
  const run = (async () => {
    const visible = panelsInView(widgets, context, controller.signal)
    await Promise.all(visible.map(widget => loadSingleWidget(widget, rethrow, controller.signal, context)))
    if (!disposed && !controller.signal.aborted && context.generation === widgetRefreshGeneration) lastRefreshedAt.value = new Date()
  })()
  widgetRefreshRequest = run
  try {
    await run
  } finally {
    signal?.removeEventListener('abort', onAbort)
    if (widgetRefreshRequest === run) widgetRefreshRequest = null
  }
}

async function loadSingleWidget(widget: Widget, rethrow = false, signal?: AbortSignal, context: WidgetRefreshContext = {
  generation: widgetRefreshGeneration, variables: { ...varValues.value }, minutes: dashMinutes.value, range: exactRange.value,
}) {
  const request = new AbortController()
  widgetRequests.set(widget.id, request)
  const requestSignal = signal ? AbortSignal.any([signal, request.signal]) : request.signal
  const isCurrent = () => !disposed && !requestSignal.aborted && context.generation === widgetRefreshGeneration
    && widgetRequests.get(widget.id) === request && dashboard.value?.widgets.some(w => w.id === widget.id)
  // Keep mounted charts and their local selections across same-scope refreshes.
  widgetLoadingMap.value[widget.id] = !widgetDataMap.value[widget.id] || !!widgetErrorMap.value[widget.id]
  widgetErrorMap.value[widget.id] = null
  try {
    const data = await fetchWidgetData(widget, context.variables, context.minutes, requestSignal, context.range ?? undefined, { kind: 'dashboard', id: props.id })
    if (isCurrent()) widgetDataMap.value[widget.id] = data
  } catch (e: any) {
    if (!isCurrent()) return
    widgetErrorMap.value[widget.id] = e.message
    if (rethrow) throw e
  } finally {
    if (isCurrent()) widgetLoadingMap.value[widget.id] = false
    if (widgetRequests.get(widget.id) === request) widgetRequests.delete(widget.id)
  }
}

function setRefresh(secs: number, updateUrl = true) {
  refreshInterval.value = secs
  if (updateUrl) {
    defaultsSaved.value = false
    router.replace({ query: { ...route.query, refresh: String(secs) }, hash: route.hash })
  }
  refreshLoop.stop()
  // Stopping an in-flight poll also cancels its deferred panels. Re-arm them for scrolling.
  if (updateUrl && widgetRefreshController?.signal.aborted) void loadAllWidgetData()
  if (secs > 0 && !exactRange.value && !invalidRange.value) {
    refreshLoop.setIntervalMs(secs * 1000)
    refreshLoop.start()
  }
}

const defaultsChanged = computed(() => !dashboard.value?.defaults
  || dashboard.value.defaults.time_range_minutes !== dashMinutes.value
  || dashboard.value.defaults.refresh_interval_secs !== refreshInterval.value)

async function saveDefaults() {
  const current = dashboard.value
  if (!current || savingDefaults.value) return
  savingDefaults.value = true
  defaultsSaved.value = false
  defaultsApi.error.value = null
  try {
    const defaults = { time_range_minutes: dashMinutes.value, refresh_interval_secs: refreshInterval.value }
    const updated = await defaultsApi.updateDashboard(props.id, {
      name: current.name, description: current.description, visibility: current.visibility,
      tags: current.tags, variables: current.variables, defaults,
    })
    if (!updated.defaults) throw new Error('The API does not support dashboard defaults yet. Update and restart query-api, then try again.')
    current.defaults = updated.defaults
    defaultsSaved.value = true
  } catch (error) {
    defaultsApi.error.value = error instanceof Error ? error.message : 'Could not save dashboard defaults. Try again.'
  } finally {
    savingDefaults.value = false
  }
}

async function handleSaveWidget(data: any) {
  if (!dashboard.value || savingWidget.value) return
  savingWidget.value = true
  widgetSaveError.value = null
  try {
    if (editingWidget.value) {
      const updated = await api.updateWidget(props.id, editingWidget.value.id, data)
      const idx = dashboard.value.widgets.findIndex(w => w.id === editingWidget.value!.id)
      if (idx >= 0) dashboard.value.widgets[idx] = updated
      delete widgetDataMap.value[updated.id]
      loadSingleWidget(updated)
    } else {
      // Append new widgets below existing ones rather than stacking at (1,1).
      const bottom = dashboard.value.widgets.reduce((m, w) => Math.max(m, w.position.row + w.position.row_span), 1)
      const placed = { ...data, position: { ...data.position, col: 1, row: bottom } }
      const widget = await api.createWidget(props.id, placed)
      dashboard.value.widgets.push(widget)
      loadSingleWidget(widget)
    }
    showAddWidget.value = false
    editingWidget.value = null
  } catch (error) {
    widgetSaveError.value = error instanceof Error ? error.message : 'Could not save the panel. Try again.'
  } finally {
    savingWidget.value = false
  }
}

async function removeWidget(wid: string) {
  if (!dashboard.value) return
  try {
    await api.deleteWidget(props.id, wid)
    dashboard.value.widgets = dashboard.value.widgets.filter(w => w.id !== wid)
    delete widgetDataMap.value[wid]
  } catch {
    // error in api.error
  }
}

async function duplicateWidget(widget: Widget) {
  if (!dashboard.value) return
  try {
    const created = await api.createWidget(props.id, {
      title: `${widget.title} (copy)`,
      widget_type: widget.widget_type,
      query_config: widget.query_config,
      position: { ...widget.position, row: widget.position.row + widget.position.row_span },
      display_config: widget.display_config || {},
    })
    dashboard.value.widgets.push(created)
    loadSingleWidget(created)
  } catch { /* error in api.error */ }
}

async function saveVariables(vars: DashboardVariable[]) {
  if (!dashboard.value) return
  try {
    await api.updateDashboard(props.id, {
      name: dashboard.value.name,
      description: dashboard.value.description,
      visibility: dashboard.value.visibility,
      tags: dashboard.value.tags,
      variables: vars,
    })
    dashboard.value.variables = vars
    showVarEditor.value = false
    await loadVarOptions()
    initVarValues()
    loadAllWidgetData()
  } catch { /* error in api.error */ }
}

async function onRestored(restored: DashboardWithWidgets) {
  dashboard.value = restored
  showHistory.value = false
  await loadVarOptions()
  initVarValues()
  loadAllWidgetData()
}

function editWidget(widget: Widget) {
  widgetSaveError.value = null
  editingWidget.value = widget
  showAddWidget.value = true
}

function openAddWidget() {
  widgetSaveError.value = null
  editingWidget.value = null
  showAddWidget.value = true
}

function widgetStyle(widget: Widget) {
  const pos = widget.position
  return {
    gridColumn: `${pos.col} / span ${pos.col_span}`,
    gridRow: `${pos.row} / span ${pos.row_span}`,
    '--widget-row-span': pos.row_span,
    '--widget-order': pos.row * 12 + pos.col,
  }
}
</script>

<template>
  <div class="dashboard-page" :class="{ 'dashboard-page--tv': tvMode }" :style="{ '--tv-grid-rows': tvGridRows }">
    <div v-if="tvMode" class="dashboard-tv-controls" role="group" aria-label="TV mode controls">
      <button v-if="!fullscreen" class="share-btn" type="button" @click="requestFullscreen">Full screen</button>
      <button ref="tvExitButton" class="share-btn" type="button" @click="exitTv" title="Exit TV mode (Escape)">
        Exit TV mode <kbd aria-hidden="true">Esc</kbd>
      </button>
    </div>
    <header v-if="!tvMode" class="dashboard-header">
      <div class="dashboard-heading">
        <router-link to="/dashboards" class="back-link"><span aria-hidden="true">←</span> All dashboards</router-link>
        <div class="dashboard-title-row">
          <h1 class="page-title">{{ dashboard?.name || 'Loading dashboard…' }}</h1>
          <span v-if="dashboard" class="dashboard-scope" :class="`dashboard-scope--${dashboard.visibility}`">
            <span class="scope-dot"></span>{{ visibilityLabel(dashboard.visibility) }}
          </span>
          <span v-if="dashboard" class="widget-count mono">{{ dashboard.widgets.length }} panels</span>
        </div>
        <p v-if="dashboard?.description" class="page-desc">{{ dashboard.description }}</p>
      </div>
      <div class="dashboard-primary-actions">
        <button ref="tvEnterButton" class="share-btn tv-mode-btn" type="button" @click="enterTv" title="Show only the dashboard in full screen">
          <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="2" y="3" width="16" height="11" rx="2"/><path d="M7 17h6M10 14v3"/></svg>
          TV mode
        </button>
        <button class="share-btn" @click="shareLink" :title="shareCopied ? 'Copied!' : 'Copy a link with the current time and variables'">
          <svg v-if="!shareCopied" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M6.5 5 9 2.5a3.2 3.2 0 0 1 4.5 4.5L11 9.5M5 6.5 2.5 9A3.2 3.2 0 0 0 7 13.5L9.5 11M5.5 10.5l5-5"/></svg>
          {{ shareCopied ? '✓ Link copied' : 'Share view' }}
        </button>
        <button v-if="dashboard && !isGuest" class="share-btn" type="button" title="See earlier versions of this dashboard" @click="showHistory = true">
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 2.5v4h4M1.8 6a6.2 6.2 0 1 1 .6 5M8 4.5V8l2.5 1.5"/></svg>
          History
        </button>
        <button v-if="canWrite" class="btn-edit" :class="{ active: editMode }" @click="editMode = !editMode">
          {{ editMode ? 'Finish editing' : 'Edit dashboard' }}
        </button>
      </div>
    </header>

    <section v-if="!tvMode" class="dashboard-control-deck" aria-label="Dashboard time and refresh controls">
      <div class="control-cluster time-control">
        <span class="control-label">TIME RANGE</span>
        <TimePicker include-seconds :model-value="dashMinutes" v-model:custom-range="exactRange"
          @update:model-value="setWindow(exactRange, $event)" />
        <button v-if="exactRange || invalidRange" type="button" class="share-btn reset-zoom" @click="setWindow(null)">Reset zoom</button>
      </div>
      <div class="control-divider"></div>
      <div v-if="exactRange || invalidRange" class="paused-label">Auto-refresh paused</div>
      <div v-else class="control-cluster refresh-control">
        <span class="control-label">REFRESH</span>
        <select
          class="refresh-select mono"
          :value="refreshInterval"
          aria-label="Auto-refresh interval"
          @change="setRefresh(Number(($event.target as HTMLSelectElement).value))"
        >
          <option v-for="opt in refreshOptions" :key="opt.value" :value="opt.value">
            {{ opt.label }}
          </option>
        </select>
        <button class="refresh-now" title="Refresh dashboard now" aria-label="Refresh dashboard now" @click="loadAllWidgetData">
          <svg viewBox="0 0 16 16" width="15" height="15" stroke="currentColor" fill="none" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2v4h-4M14 6a6 6 0 1 0 0 4"/></svg>
        </button>
      </div>
      <div class="refresh-status mono" :class="{ live: isAutoRefreshing }">
        <span v-if="!exactRange && dashboard?.widgets.some(widget => widget.widget_type === 'timeseries') && !editMode" class="zoom-hint">Drag on a time series to zoom</span>
        <span class="refresh-dot"></span>
        {{ isAutoRefreshing ? `Live · ${refreshLabel}` : refreshLabel }}
      </div>
    </section>

    <div v-if="editMode && canWrite && !tvMode && !invalidRange" class="dashboard-defaults">
      <div class="dashboard-defaults-copy">
        <strong>Default view</strong>
        <span v-if="exactRange">Reset zoom to save a rolling time range as the default.</span>
        <span v-else>Save the current time range and refresh interval for everyone opening this dashboard.</span>
        <span v-if="defaultsApi.error.value" class="defaults-error" role="alert">{{ defaultsApi.error.value }}</span>
        <span v-else-if="defaultsSaved" class="defaults-success" role="status">Dashboard defaults saved.</span>
      </div>
      <button class="share-btn" type="button" :disabled="!!exactRange || loadingDashboard || savingDefaults || !defaultsChanged" @click="saveDefaults">
        {{ savingDefaults ? 'Saving…' : 'Save as defaults' }}
      </button>
    </div>

    <div v-if="editMode" class="edit-mode-bar">
      <div class="edit-mode-copy">
        <span class="edit-mode-mark">EDIT</span>
        <span class="desktop-layout-tip">Drag panels to move them. Use the corner handle to resize.</span>
        <span class="stacked-layout-tip">Panels are stacked on this screen. Use a wider window to move them.</span>
      </div>
      <div class="edit-mode-actions">
        <button class="btn-edit" @click="showVarEditor = true">Manage variables</button>
        <button class="btn-add" @click="openAddWidget">+ Add panel</button>
      </div>
    </div>

    <!-- ── Template variable bar ── -->
    <div v-if="variables.length && !tvMode" class="dash-var-bar">
      <span class="control-label variable-heading">FILTERS</span>
      <div v-for="v in variables" :key="v.name" class="dash-var">
        <label class="dash-var-label">{{ varLabel(v) }}</label>
        <select
          v-if="v.type !== 'textbox'"
          class="dash-var-select mono"
          :value="varValues[v.name]"
          @change="onVarChange(v.name, ($event.target as HTMLSelectElement).value)"
        >
          <option v-if="v.include_all" :value="VAR_ALL">All</option>
          <option v-for="opt in (varOptions[v.name] || [])" :key="opt" :value="opt">{{ opt }}</option>
        </select>
        <input
          v-else
          class="dash-var-select mono"
          :value="varValues[v.name]"
          @change="onVarChange(v.name, ($event.target as HTMLInputElement).value)"
          :placeholder="v.name"
        />
      </div>
    </div>

    <div v-if="api.error.value" class="empty-state card">
      <div class="empty-state-icon" style="color: var(--error)">!</div>
      <div>{{ api.error.value }}</div>
    </div>

    <div v-else-if="dashboard && dashboard.widgets.length === 0" class="empty-state card">
      <div class="empty-state-icon">+</div>
      <strong>This dashboard is ready for its first signal</strong>
      <div class="text-secondary" style="font-size: 11px">Add a time series, stat, bar chart, or table to start answering an operational question.</div>
      <button v-if="canWrite && !tvMode" class="btn-add empty-add" @click="editMode = true; openAddWidget()">Add first panel</button>
    </div>

    <p v-else-if="invalidRange" role="alert" class="text-secondary">Choose a valid time range of up to 365 days or reset the zoom.</p>
    <div v-else ref="gridRef" class="widget-grid">
      <div
        v-for="widget in dashboard?.widgets || []"
        :key="widget.id"
        class="widget-cell"
        :style="widgetStyle(widget)"
        :class="{ 'widget-dragging': draggingWidgetId === widget.id || resizingWidgetId === widget.id }"
      >
        <WidgetWrapper
          :title="titleFor(widget)"
          :type="widget.widget_type"
          :display-config="widget.display_config"
          :description="(widget.display_config?.description as string) || ''"
          :caption="(widget.display_config?.caption as string) || ''"
          :source-label="panelSourceLabel(widget)"
          :range-label="panelRangeLabel"
          :unit="(widget.display_config?.unit as string) || ''"
          :histogram-bucket-count="(widget.display_config?.histogram_bucket_count as number) || 20"
          :pie-style="widget.display_config?.pie_style as PieStyle | undefined"
          :pie-calculation="widget.display_config?.pie_calculation as PieCalculation | undefined"
          :pie-sort="widget.display_config?.pie_sort as PieSort | undefined"
          :pie-legend-position="widget.display_config?.pie_legend_position as 'right' | 'bottom' | undefined"
          :display-mode="widget.display_config?.display_mode as 'lines' | 'stacked-lines' | undefined"
          :fill="widget.display_config?.fill as boolean | undefined"
          :data="widgetDataMap[widget.id]"
          :deploys="deploys"
          :loading="widgetLoadingMap[widget.id]"
          :error="widgetErrorMap[widget.id]"
          :edit-mode="editMode"
          :notebookable="canWrite && !tvMode"
          :expandable="!tvMode"
          :zoomed="!!exactRange"
          @range-select="zoomDashboard"
          @reset-zoom="setWindow(null)"
          @add-to-notebook="addToNotebook(widget)"
          @edit="editWidget(widget)"
          @duplicate="duplicateWidget(widget)"
          @remove="removeWidget(widget.id)"
          @dragstart="onDragStart(widget, $event)"
          @resizestart="onResizeStart(widget, $event)"
        />
      </div>
      <!-- Drag ghost -->
      <div v-if="dragGhost" class="widget-ghost" :style="ghostStyle(dragGhost)"></div>
      <!-- Resize ghost -->
      <div v-if="resizeGhost" class="widget-ghost widget-ghost-resize" :style="ghostStyle(resizeGhost)"></div>
    </div>

    <button v-if="editMode && dashboard?.widgets.length" class="add-panel-zone" @click="openAddWidget">
      <span class="add-panel-glyph">+</span>
      <span class="add-panel-copy">
        <strong>Add visualization</strong>
        <small>Build a panel from spans, logs, or metrics</small>
      </span>
      <span class="add-panel-types mono">TIME SERIES · STAT · BAR · PIE · TABLE</span>
    </button>

    <WidgetEditor
      v-if="showAddWidget"
      :widget="editingWidget"
      :dashboard-id="id"
      :variables="variables"
      :var-values="varValues"
      :saving="savingWidget"
      :save-error="widgetSaveError"
      @save="handleSaveWidget"
      @cancel="showAddWidget = false; editingWidget = null"
    />

    <VariableEditor
      v-if="showVarEditor"
      :variables="variables"
      @save="saveVariables"
      @cancel="showVarEditor = false"
    />

    <AddToNotebookDialog :draft="notebookDraft" @close="notebookDraft = null" />
    <DashboardHistory
      v-if="showHistory && dashboard"
      :dashboard="dashboard"
      :can-restore="canWrite"
      @restored="onRestored"
      @close="showHistory = false"
    />
  </div>
</template>

<style scoped src="../styles/views/DashboardView.css"></style>
