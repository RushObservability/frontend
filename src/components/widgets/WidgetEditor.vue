<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import type { Widget, WidgetType, WidgetPosition, WidgetQueryConfig, WidgetPanelQuery, Filter, QueryFilter, DashboardVariable, WidgetData } from '../../types'
import QueryBuilder from '../QueryBuilder.vue'
import PromqlEditor from '../PromqlEditor.vue'
import { useWidgetData } from '../../composables/useWidgetData'
import { useApi } from '../../composables/useApi'
import CounterWidget from './CounterWidget.vue'
import BarWidget from './BarWidget.vue'
import TableWidget from './TableWidget.vue'
import TimeseriesWidget from './TimeseriesWidget.vue'
import HeatmapWidget from './HeatmapWidget.vue'
import HistogramWidget from './HistogramWidget.vue'
import PieWidget from './PieWidget.vue'
import LogPatternsWidget from './LogPatternsWidget.vue'
import StateTimelineWidget from './StateTimelineWidget.vue'
import ScatterWidget from './ScatterWidget.vue'
import { timelineStates, STATE_COLORS } from '../../lib/dashboardPanels'
import type { PieStyle, PieCalculation, PieSort } from '../../lib/pie'
import { buildHistogram } from '../../lib/histogram'

const props = defineProps<{
  widget?: Widget | null
  /** The dashboard or notebook (see context) the panel belongs to; previews name it as the workload source. */
  dashboardId: string
  /** Where the panel lives, for the editor's breadcrumb and save button. Defaults to dashboard. */
  context?: 'dashboard' | 'notebook'
  variables?: DashboardVariable[]
  varValues?: Record<string, string>
  saving?: boolean
  saveError?: string | null
}>()

const emit = defineEmits<{
  save: [data: {
    title: string
    widget_type: WidgetType
    query_config: WidgetQueryConfig
    position: WidgetPosition
    display_config: Record<string, unknown>
  }]
  cancel: []
}>()

const { fetchWidgetData } = useWidgetData()

// ── Form state ──
const title = ref('')
const widgetType = ref<WidgetType>('timeseries')
const timeRangeMinutes = ref(60)
const nlText = ref('')
const nlBusy = ref(false)
const nlError = ref('')
const api = useApi()
const colSpan = ref(6)
const rowSpan = ref(2)
const description = ref('')
const unit = ref('')
const fill = ref(false)
const histogramBucketCount = ref(20)
const pieStyle = ref<PieStyle>('donut')
const pieCalculation = ref<PieCalculation>('last')
const pieSort = ref<PieSort>('descending')
const pieLegendPosition = ref<'right' | 'bottom'>('right')
const legendMode = ref<'list' | 'table'>('list')
const displayMode = ref<'lines' | 'stacked-lines'>('lines')
const states = ref(timelineStates(undefined))
const xLabel = ref(''), yLabel = ref(''), xUnit = ref('')
const statesError = computed(() => states.value.some(s => !s.label.trim() || !Number.isFinite(s.value)) || new Set(states.value.map(s => s.value)).size !== states.value.length ? 'Each state needs a unique numeric value and a name.' : '')
const activeEditorTab = ref<'query' | 'panel'>('query')

interface EditorQuery extends Omit<WidgetPanelQuery, 'filters'> {
  filters: QueryFilter[]
}

const QUERY_COLORS = ['#3b82f6', '#47b881', '#e5584f', '#8b5cf6', '#ec4899', '#14b8a6', '#f97316', '#eab308']
const queries = ref<EditorQuery[]>([])
const activeQueryId = ref('A')

function nextRefId(): string {
  const used = new Set(queries.value.map(query => query.ref_id))
  for (let i = 0; i < 26; i += 1) {
    const refId = String.fromCharCode(65 + i)
    if (!used.has(refId)) return refId
  }
  return `Q${queries.value.length + 1}`
}

function makeQuery(seed: Partial<EditorQuery> = {}): EditorQuery {
  const refId = seed.ref_id || nextRefId()
  return {
    ref_id: refId,
    source: seed.source || 'spans',
    alias: seed.alias || '',
    color: seed.color || QUERY_COLORS[queries.value.length % QUERY_COLORS.length],
    axis: seed.axis || 'left',
    hidden: seed.hidden || false,
    filters: seed.filters || [],
    group_by: seed.group_by ?? [],
    aggregation: seed.aggregation || 'count',
    interval: seed.interval || '1m',
    limit: seed.limit || 10,
    promql: seed.promql || '',
    x_field: seed.x_field || '',
    y_field: seed.y_field || '',
  }
}

const activeQuery = computed(() => queries.value.find(query => query.ref_id === activeQueryId.value) || queries.value[0]!)
const source = computed({
  get: () => activeQuery.value.source,
  set: (value: WidgetPanelQuery['source']) => { activeQuery.value.source = value },
})
const interval = computed({
  get: () => activeQuery.value.interval || '1m',
  set: (value: string) => { activeQuery.value.interval = value },
})
const groupBy = computed({
  get: () => activeQuery.value.group_by?.[0] || '',
  set: (value: string) => { activeQuery.value.group_by = value ? [value] : [] },
})
const apmMetric = computed({
  get: () => activeQuery.value.aggregation || 'count',
  set: (value: string) => { activeQuery.value.aggregation = value },
})
const limit = computed({
  get: () => activeQuery.value.limit || 10,
  set: (value: number) => { activeQuery.value.limit = value },
})
const promql = computed({
  get: () => activeQuery.value.promql || '',
  set: (value: string) => { activeQuery.value.promql = value },
})
const builderFilters = computed({
  get: () => activeQuery.value.filters,
  set: (value: QueryFilter[]) => { activeQuery.value.filters = value },
})

const VIZ = [
  { type: 'timeseries' as WidgetType, label: 'Time series', glyph: '∿', note: 'Trend values over time' },
  { type: 'heatmap' as WidgetType, label: 'Heatmap', glyph: '▦', note: 'Compare values by group and time' },
  { type: 'histogram' as WidgetType, label: 'Histogram', glyph: '▥', note: 'Count values in numeric ranges' },
  { type: 'pie' as WidgetType, label: 'Pie chart', glyph: '◔', note: 'Compare shares as a pie or donut' },
  { type: 'counter' as WidgetType, label: 'Stat', glyph: '#', note: 'One prominent value' },
  { type: 'bar' as WidgetType, label: 'Bar chart', glyph: '▊', note: 'Compare grouped values' },
  { type: 'table' as WidgetType, label: 'Table', glyph: '☰', note: 'Inspect detailed rows' },
  { type: 'log-patterns' as WidgetType, label: 'Log patterns', glyph: '≋', note: 'Group recurring log messages and see their volume' },
  { type: 'state-timeline' as WidgetType, label: 'State timeline', glyph: '━', note: 'Map metric values to named states over time' },
  { type: 'scatter' as WidgetType, label: 'Scatter plot', glyph: '⠿', note: 'Compare two numeric fields on the same event' },
]

const APM_METRICS = [
  { value: 'count', label: 'Requests', note: 'Request volume', unit: 'count' },
  { value: 'error_count', label: '5xx errors', note: 'Server errors', unit: 'count' },
  { value: 'error_rate', label: 'Error rate', note: '5xx / requests', unit: '%' },
  { value: 'avg', label: 'Avg latency', note: 'Mean duration', unit: 'ms' },
  { value: 'p50', label: 'P50 latency', note: 'Typical request', unit: 'ms' },
  { value: 'p95', label: 'P95 latency', note: 'Slow tail', unit: 'ms' },
  { value: 'p99', label: 'P99 latency', note: 'Extreme tail', unit: 'ms' },
]

const APM_GROUPS = [
  { value: '', label: 'No split — one series' },
  { value: 'service_name', label: 'Service' },
  { value: 'http_path', label: 'Endpoint / route' },
  { value: 'http_method', label: 'HTTP method' },
  { value: 'http_status_code', label: 'Status code' },
  { value: 'status', label: 'Span status' },
]

const APM_PRESETS = [
  { id: '4xx', label: '4xx only', filters: [['http_status_code', '>=', '400'], ['http_status_code', '<', '500']] },
  { id: '5xx', label: '5xx only', filters: [['http_status_code', '>=', '500'], ['http_status_code', '<', '600']] },
  { id: '500ms', label: 'Slow > 500ms', filters: [['duration_ns', '>=', '500000000']] },
  { id: '1s', label: 'Slow > 1s', filters: [['duration_ns', '>=', '1000000000']] },
] as const

function applyApmPreset(preset: typeof APM_PRESETS[number]) {
  const next = [...activeQuery.value.filters]
  preset.filters.forEach(([field, op, value]) => {
    const exists = next.some(filter => filter.field === field && filter.op === op && filter.value === value)
    if (!exists) next.push({ id: crypto.randomUUID(), field, op, value })
  })
  activeQuery.value.filters = next
}

function isApmPresetActive(preset: typeof APM_PRESETS[number]): boolean {
  return preset.filters.every(([field, op, value]) =>
    activeQuery.value.filters.some(filter => filter.field === field && filter.op === op && filter.value === value),
  )
}

const metricsOk = computed(() => ['timeseries', 'heatmap', 'histogram', 'pie', 'counter', 'state-timeline'].includes(widgetType.value))

watch(() => props.widget, (widget) => {
  if (!widget) {
    states.value = timelineStates(undefined)
    xLabel.value = ''; yLabel.value = ''; xUnit.value = ''
    fill.value = false
    histogramBucketCount.value = 20
    pieStyle.value = 'donut'
    pieCalculation.value = 'last'
    pieSort.value = 'descending'
    pieLegendPosition.value = 'right'
    legendMode.value = 'list'
    displayMode.value = 'lines'
    queries.value = [makeQuery({ ref_id: 'A' })]
    activeQueryId.value = 'A'
    return
  }
  title.value = widget.title
  states.value = timelineStates(widget.display_config?.states)
  xLabel.value = String(widget.display_config?.x_label || '')
  yLabel.value = String(widget.display_config?.y_label || '')
  xUnit.value = String(widget.display_config?.x_unit || '')
  widgetType.value = widget.widget_type
  timeRangeMinutes.value = widget.query_config.time_range_minutes || 60
  colSpan.value = widget.position.col_span || 6
  rowSpan.value = widget.position.row_span || 2
  description.value = (widget.display_config?.description as string) || ''
  unit.value = (widget.display_config?.unit as string) || ''
  histogramBucketCount.value = Number(widget.display_config?.histogram_bucket_count) || 20
  pieStyle.value = widget.display_config?.pie_style === 'pie' ? 'pie' : 'donut'
  pieCalculation.value = widget.display_config?.pie_calculation === 'sum' ? 'sum' : widget.display_config?.pie_calculation === 'mean' ? 'mean' : 'last'
  pieSort.value = widget.display_config?.pie_sort === 'none' ? 'none' : widget.display_config?.pie_sort === 'ascending' ? 'ascending' : 'descending'
  pieLegendPosition.value = widget.display_config?.pie_legend_position === 'bottom' ? 'bottom' : 'right'
  legendMode.value = widget.display_config?.legend_mode === 'table' ? 'table' : 'list'
  displayMode.value = widget.display_config?.display_mode === 'stacked-lines' ? 'stacked-lines' : 'lines'
  fill.value = typeof widget.display_config?.fill === 'boolean'
    ? widget.display_config.fill
    : displayMode.value === 'stacked-lines' || (widget.widget_type === 'timeseries' && !widget.query_config.queries?.length && widget.query_config.source === 'logs')

  const stored = widget.query_config.queries?.length
    ? widget.query_config.queries
    : [{
        ref_id: 'A',
        source: widget.query_config.source || 'spans',
        filters: widget.query_config.filters || [],
        group_by: widget.query_config.group_by,
        aggregation: widget.query_config.aggregation,
        interval: widget.query_config.interval,
        limit: widget.query_config.limit,
        promql: widget.query_config.promql,
        x_field: widget.query_config.x_field,
        y_field: widget.query_config.y_field,
      } satisfies WidgetPanelQuery]
  queries.value = stored.map((query, index) => makeQuery({
    ...query,
    color: query.color || QUERY_COLORS[index % QUERY_COLORS.length],
    filters: (query.filters || []).map((filter: Filter) => ({
      id: crypto.randomUUID(), field: filter.field, op: filter.op, value: String(filter.value),
    })),
  }))
  activeQueryId.value = queries.value[0]!.ref_id
}, { immediate: true })

function setDisplayMode(mode: 'lines' | 'stacked-lines') {
  displayMode.value = mode
  if (mode === 'stacked-lines') fill.value = true
}

// If a non-metrics-capable viz is chosen while in metrics mode, fall back to spans.
watch([widgetType], () => {
  if (['log-patterns', 'state-timeline', 'scatter'].includes(widgetType.value)) {
    queries.value = queries.value.slice(0, 1)
    activeQueryId.value = queries.value[0]!.ref_id
    queries.value.forEach(query => {
      if (widgetType.value === 'log-patterns') query.source = 'logs'
      if (widgetType.value === 'state-timeline') query.source = 'metrics'
      if (widgetType.value === 'scatter') {
        if (query.source === 'metrics') query.source = 'spans'
        if (!query.x_field) query.x_field = query.source === 'logs' ? 'body.bytes' : 'attributes.http.request.body.size'
        if (!query.y_field) query.y_field = query.source === 'logs' ? 'body.duration_ms' : 'duration_ms'
        if (props.widget?.widget_type !== 'scatter') query.limit = 500
      }
    })
  }
  if (!metricsOk.value) {
    queries.value.forEach((query) => { if (query.source === 'metrics') query.source = 'spans' })
  }
})

function addQuery() {
  if ((widgetType.value !== 'timeseries' && widgetType.value !== 'heatmap' && widgetType.value !== 'histogram') || queries.value.length >= 8) return
  const query = makeQuery({ source: source.value })
  queries.value.push(query)
  activeQueryId.value = query.ref_id
}

function duplicateQuery(query: EditorQuery) {
  if ((widgetType.value !== 'timeseries' && widgetType.value !== 'heatmap' && widgetType.value !== 'histogram') || queries.value.length >= 8) return
  const copy = makeQuery({
    ...query,
    ref_id: nextRefId(),
    alias: query.alias ? `${query.alias} copy` : '',
    color: QUERY_COLORS[queries.value.length % QUERY_COLORS.length],
    filters: query.filters.map(filter => ({ ...filter, id: crypto.randomUUID() })),
  })
  queries.value.push(copy)
  activeQueryId.value = copy.ref_id
}

function removeQuery(query: EditorQuery) {
  if (queries.value.length === 1) return
  const index = queries.value.findIndex(item => item.ref_id === query.ref_id)
  queries.value = queries.value.filter(item => item.ref_id !== query.ref_id)
  if (activeQueryId.value === query.ref_id) {
    activeQueryId.value = queries.value[Math.min(index, queries.value.length - 1)]!.ref_id
  }
}

function buildPanelQuery(query: EditorQuery): WidgetPanelQuery {
  const filters: Filter[] = query.filters
    .filter(filter => filter.field && filter.value)
    .map((filter) => {
      const numericValue = Number(filter.value)
      return { field: filter.field, op: filter.op, value: isNaN(numericValue) ? filter.value : numericValue }
    })
  return {
    ref_id: query.ref_id,
    source: query.source,
    alias: query.alias?.trim() || undefined,
    color: query.color,
    axis: query.axis || 'left',
    hidden: query.hidden,
    filters,
    group_by: query.group_by,
    aggregation: query.aggregation,
    interval: query.interval,
    limit: query.limit,
    promql: query.source === 'metrics' ? query.promql : undefined,
    x_field: widgetType.value === 'scatter' ? query.x_field?.trim() : undefined,
    y_field: widgetType.value === 'scatter' ? query.y_field?.trim() : undefined,
  }
}

function buildQueryConfig(): WidgetQueryConfig {
  const panelQueries = queries.value.map(buildPanelQuery)
  const first = panelQueries[0]!
  return {
    time_range_minutes: timeRangeMinutes.value,
    queries: panelQueries,
    // Mirror query A at the top level for backwards compatibility with older clients.
    filters: first.filters,
    group_by: first.group_by,
    aggregation: first.aggregation,
    interval: first.interval,
    limit: first.limit,
    source: first.source,
    promql: first.promql,
    x_field: first.x_field,
    y_field: first.y_field,
  }
}

// ── Live preview (debounced) ──
const previewData = ref<WidgetData | null>(null)
const previewHistogram = computed(() => buildHistogram(previewData.value?.series || [], histogramBucketCount.value))
const previewLoading = ref(false)
const previewError = ref<string | null>(null)
let previewTimer: ReturnType<typeof setTimeout> | undefined
let previewController: AbortController | undefined
let previewGeneration = 0

function refreshPreview() {
  clearTimeout(previewTimer)
  previewController?.abort()
  const generation = ++previewGeneration
  previewTimer = setTimeout(async () => {
    previewLoading.value = true
    previewError.value = null
    try {
      const controller = new AbortController()
      previewController = controller
      const temp: Widget = {
        id: 'preview', dashboard_id: props.dashboardId, title: title.value,
        widget_type: widgetType.value, query_config: buildQueryConfig(),
        position: { col: 1, row: 1, col_span: colSpan.value, row_span: rowSpan.value },
        display_config: {}, created_at: '', updated_at: '',
      }
      const data = await fetchWidgetData(temp, props.varValues || {}, undefined, controller.signal, undefined, { kind: props.context ?? 'dashboard', id: props.dashboardId })
      if (generation === previewGeneration) previewData.value = data
    } catch (e: any) {
      if (generation === previewGeneration && e?.name !== 'AbortError') {
        previewError.value = e?.message || 'Preview failed'
        previewData.value = null
      }
    } finally {
      if (generation === previewGeneration) previewLoading.value = false
    }
  }, 400)
}

watch([widgetType, timeRangeMinutes, queries], refreshPreview, { deep: true, immediate: true })

function handleEditorKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') emit('cancel')
}

onMounted(() => window.addEventListener('keydown', handleEditorKeydown))
onUnmounted(() => {
  clearTimeout(previewTimer)
  previewController?.abort()
  previewGeneration++
  window.removeEventListener('keydown', handleEditorKeydown)
})

// ── Variable chips ──
const availableVars = computed(() => (props.variables || []).map(v => `$${v.name}`))
function insertVar(token: string) {
  if (source.value === 'metrics') {
    promql.value = (promql.value + (promql.value && !promql.value.endsWith(' ') ? ' ' : '') + token)
  }
}

async function applyNl() {
  const text = nlText.value.trim()
  if (!text || nlBusy.value) return
  nlBusy.value = true
  nlError.value = ''
  try {
    // Metric names only sharpen the result; generate without them if the lookup fails.
    const metricNames = await api.promLabelValues('__name__').catch(() => [] as string[])
    const data = await api.parsePromql(text, metricNames)
    if (data?.promql) promql.value = data.promql
    else nlError.value = 'No query could be generated from that description.'
  } catch (error: any) {
    nlError.value = error?.status === 501
      ? 'Query generation is not available: no LLM provider is configured.'
      : error?.message || 'Query generation failed.'
  } finally { nlBusy.value = false }
}

function save() {
  if (widgetType.value === 'state-timeline' && statesError.value) return
  // Preserve any existing display_config keys (e.g. color), then layer in the
  // user-editable description/unit.
  const displayConfig: Record<string, unknown> = { ...(props.widget?.display_config || {}) }
  const desc = description.value.trim()
  const u = unit.value.trim()
  if (desc) displayConfig.description = desc; else delete displayConfig.description
  if (u) displayConfig.unit = u; else delete displayConfig.unit
  if (widgetType.value === 'state-timeline') displayConfig.states = states.value.map(s => ({ ...s, label: s.label.trim() }))
  else delete displayConfig.states
  for (const [key, value] of [['x_label', xLabel.value], ['y_label', yLabel.value], ['x_unit', xUnit.value]]) {
    if (widgetType.value === 'scatter' && value?.trim()) displayConfig[key!] = value.trim()
    else delete displayConfig[key!]
  }
  if (widgetType.value === 'timeseries') {
    displayConfig.fill = fill.value
    displayConfig.display_mode = displayMode.value
    if (legendMode.value === 'table') displayConfig.legend_mode = 'table'
    else delete displayConfig.legend_mode
  } else {
    delete displayConfig.fill
    delete displayConfig.display_mode
    delete displayConfig.legend_mode
  }
  if (widgetType.value === 'histogram') displayConfig.histogram_bucket_count = Math.max(2, Math.min(50, Math.round(histogramBucketCount.value) || 20))
  else delete displayConfig.histogram_bucket_count
  if (widgetType.value === 'pie') {
    displayConfig.pie_style = pieStyle.value
    displayConfig.pie_calculation = pieCalculation.value
    displayConfig.pie_sort = pieSort.value
    displayConfig.pie_legend_position = pieLegendPosition.value
  } else {
    for (const key of ['pie_style', 'pie_calculation', 'pie_sort', 'pie_legend_position']) delete displayConfig[key]
  }
  emit('save', {
    title: title.value || 'Untitled',
    widget_type: widgetType.value,
    query_config: buildQueryConfig(),
    position: { col: props.widget?.position.col || 1, row: props.widget?.position.row || 1, col_span: colSpan.value, row_span: rowSpan.value },
    display_config: displayConfig,
  })
}
</script>

<template>
  <div class="we-workbench" role="dialog" aria-modal="true" :aria-label="widget ? 'Edit panel' : 'Add panel'">
    <header class="we-header">
      <div class="we-heading">
        <div class="we-breadcrumb">{{ (context || 'dashboard').toUpperCase() }} <span>/</span> {{ widget ? 'EDIT PANEL' : 'NEW PANEL' }}</div>
        <div class="we-title-row">
          <h2>{{ widget ? 'Edit panel' : 'Add visualization' }}</h2>
          <span class="we-context-chip">{{ queries.length > 1 ? `mixed · ${queries.length} queries` : source }}</span>
          <span class="we-context-chip">{{ VIZ.find(v => v.type === widgetType)?.label }}</span>
        </div>
      </div>
      <div class="we-header-actions">
        <button class="btn btn-secondary" @click="emit('cancel')">Cancel</button>
        <button class="btn btn-primary" :disabled="saving || (widgetType === 'state-timeline' && !!statesError) || (widgetType === 'scatter' && (!activeQuery.x_field?.trim() || !activeQuery.y_field?.trim()))" @click="save">{{ saving ? 'Saving…' : widget ? 'Apply changes' : `Add to ${context || 'dashboard'}` }}</button>
      </div>
    </header>
    <p v-if="saveError" class="we-save-error" role="alert">{{ saveError }} Your edits are still here.</p>

    <div class="we-body">
      <main class="we-preview">
        <div class="we-preview-toolbar">
          <div>
            <span class="we-preview-label">LIVE PREVIEW</span>
            <span class="we-preview-note">Updates as you configure the panel</span>
          </div>
          <div class="we-preview-state mono" :class="{ error: previewError, warning: previewData?.query_errors?.length }">
            <span></span>{{ previewLoading ? 'Querying…' : previewError ? 'Query error' : previewData?.query_errors?.length ? `${previewData.query_errors.length} query issue` : 'Preview ready' }}
          </div>
        </div>
        <div class="we-preview-canvas">
          <section class="we-panel-preview" :style="{ '--preview-ratio': `${Math.max(3, colSpan)} / ${Math.max(2, rowSpan)}` }">
            <header class="we-panel-header">
              <div>
                <strong>{{ title || 'Untitled panel' }}</strong>
                <span v-if="description">{{ description }}</span>
              </div>
              <span class="we-panel-menu">•••</span>
            </header>
            <div class="we-preview-stage">
              <div v-if="previewLoading" class="we-preview-msg"><span class="we-spinner"></span>Running query</div>
              <div v-else-if="previewError" class="we-preview-msg we-preview-error"><strong>Preview failed</strong><span>{{ previewError }}</span></div>
              <template v-else-if="previewData">
                <CounterWidget v-if="widgetType === 'counter'" :value="previewData.count || 0" :label="title || 'Stat'" />
                <BarWidget v-else-if="widgetType === 'bar'" :groups="previewData.groups || []" />
                <PieWidget v-else-if="widgetType === 'pie'" :data="previewData" :pie-style="pieStyle" :calculation="pieCalculation" :sort="pieSort" :legend-position="pieLegendPosition" :unit="unit" />
                <LogPatternsWidget v-else-if="widgetType === 'log-patterns'" :patterns="previewData.patterns || []" :total="previewData.pattern_total || 0" :time-domain="previewData.time_domain" />
                <StateTimelineWidget v-else-if="widgetType === 'state-timeline' && previewData.time_domain" :series="previewData.series || []" :time-domain="previewData.time_domain" :step-secs="previewData.step_secs" :states="states" />
                <ScatterWidget v-else-if="widgetType === 'scatter'" :points="previewData.scatter_points || []" :x-label="xLabel || activeQuery.x_field || 'X'" :y-label="yLabel || activeQuery.y_field || 'Y'" :x-unit="xUnit" :y-unit="unit" :source="previewData.source" :truncated="previewData.truncated" :time-domain="previewData.time_domain" />
                <TableWidget v-else-if="widgetType === 'table'" :rows="(previewData.rows || []) as Record<string, unknown>[]" />
                <TimeseriesWidget v-else-if="widgetType === 'timeseries'" :buckets="previewData.buckets || []" :series="previewData.series" :unit="unit" :legend-mode="legendMode" :display-mode="displayMode" :time-domain="previewData.time_domain" :fill="fill" :truncated="previewData.truncated" />
                <HeatmapWidget v-else-if="widgetType === 'heatmap'" :series="previewData.series || []" :time-domain="previewData.time_domain" :unit="unit" :truncated="previewData.truncated" />
                <HistogramWidget v-else-if="widgetType === 'histogram'" :bins="previewHistogram.bins.map(bin => ({ ...bin, key: `${bin.key}${unit ? ` ${unit}` : ''}` }))" :min-label="`${previewHistogram.minLabel}${unit ? ` ${unit}` : ''}`" :max-label="`${previewHistogram.maxLabel}${unit ? ` ${unit}` : ''}`" :axis-unit="unit" color="var(--blue, #3b82f6)" unit="samples" />
              </template>
              <div v-else class="we-preview-msg"><strong>No preview yet</strong><span>Configure a query in the panel editor.</span></div>
            </div>
          </section>
        </div>
        <footer class="we-query-summary mono">
          <span v-for="query in queries" :key="query.ref_id" class="we-summary-query" :class="{ hidden: query.hidden }">
            <i :style="{ background: query.color }"></i><strong>{{ query.ref_id }}</strong> {{ query.source }}<template v-if="query.alias"> · {{ query.alias }}</template>
          </span>
          <span>Range <strong>{{ timeRangeMinutes >= 60 ? `${timeRangeMinutes / 60}h` : `${timeRangeMinutes}m` }}</strong></span>
        </footer>
      </main>

      <aside class="we-config">
        <label class="we-title-field">
          <span>Panel title</span>
          <input v-model="title" class="we-input we-title-input" placeholder="Name this panel" />
        </label>

        <div class="we-tabs" role="tablist" aria-label="Panel editor sections">
          <button :class="{ active: activeEditorTab === 'query' }" role="tab" @click="activeEditorTab = 'query'">Query</button>
          <button :class="{ active: activeEditorTab === 'panel' }" role="tab" @click="activeEditorTab = 'panel'">Panel</button>
        </div>

        <div v-if="activeEditorTab === 'query'" class="we-config-scroll">
          <section class="we-query-stack-section">
            <div class="we-query-stack-header">
              <div><strong>Queries</strong><span>{{ queries.filter(query => !query.hidden).length }} running · {{ queries.length }}/8</span></div>
              <button class="we-add-query" :disabled="(widgetType !== 'timeseries' && widgetType !== 'heatmap' && widgetType !== 'histogram') || queries.length >= 8" :title="widgetType === 'timeseries' || widgetType === 'heatmap' || widgetType === 'histogram' ? 'Add another query' : 'Multiple queries are available for Time series, Heatmap, and Histogram panels'" @click="addQuery">+ Add query</button>
            </div>
            <div class="we-query-stack">
              <div
                v-for="query in queries"
                :key="query.ref_id"
                class="we-query-row"
                :class="{ active: activeQueryId === query.ref_id, hidden: query.hidden }"
                role="button"
                tabindex="0"
                @click="activeQueryId = query.ref_id"
                @keydown.enter="activeQueryId = query.ref_id"
              >
                <span class="we-query-ref">{{ query.ref_id }}</span>
                <span class="we-query-color" :style="{ background: query.color }"></span>
                <span class="we-query-copy">
                  <strong>{{ query.alias || `${query.source === 'spans' ? 'APM' : query.source.charAt(0).toUpperCase() + query.source.slice(1)} query` }}</strong>
                  <small>{{ query.source }}<template v-if="query.source === 'metrics' && query.promql"> · PromQL configured</template><template v-else> · {{ query.filters.length }} filters</template></small>
                </span>
                <span class="we-query-actions">
                  <button :title="query.hidden ? 'Show query' : 'Hide query'" :aria-label="query.hidden ? `Show query ${query.ref_id}` : `Hide query ${query.ref_id}`" @click.stop="query.hidden = !query.hidden">{{ query.hidden ? '○' : '●' }}</button>
                  <button title="Duplicate query" :aria-label="`Duplicate query ${query.ref_id}`" :disabled="(widgetType !== 'timeseries' && widgetType !== 'heatmap' && widgetType !== 'histogram') || queries.length >= 8" @click.stop="duplicateQuery(query)">⧉</button>
                  <button title="Remove query" :aria-label="`Remove query ${query.ref_id}`" :disabled="queries.length === 1" @click.stop="removeQuery(query)">×</button>
                </span>
              </div>
            </div>
            <div v-if="widgetType !== 'timeseries' && widgetType !== 'heatmap' && widgetType !== 'histogram'" class="we-query-note">Multiple queries are available on Time series, Heatmap, and Histogram panels. This visualization uses query {{ queries[0]?.ref_id }}.</div>
          </section>

          <section class="we-config-section">
            <div class="we-section-heading"><span>{{ activeQuery.ref_id }}</span><div><strong>Query identity</strong><small>Each query can use a different signal and series style</small></div></div>
            <div class="we-source-toggle">
              <button class="we-seg" :class="{ active: source === 'spans' }" :disabled="widgetType === 'log-patterns' || widgetType === 'state-timeline'" @click="source = 'spans'">APM</button>
              <button class="we-seg" :class="{ active: source === 'logs' }" :disabled="widgetType === 'state-timeline'" @click="source = 'logs'">Logs</button>
              <button class="we-seg" :class="{ active: source === 'metrics' }" :disabled="!metricsOk" :title="metricsOk ? '' : 'Metrics supports Time series, Heatmap, Histogram, and Stat panels'" @click="metricsOk && (source = 'metrics')">Metrics</button>
            </div>
            <div v-if="!['log-patterns', 'state-timeline', 'scatter'].includes(widgetType)" class="we-query-identity">
              <div class="we-field">
                <label class="we-label">Series label</label>
                <input v-model="activeQuery.alias" class="we-input" :placeholder="`Query ${activeQuery.ref_id}`" />
              </div>
              <div class="we-field">
                <label class="we-label">Line color</label>
                <div class="we-color-picker" aria-label="Series color">
                  <button v-for="color in QUERY_COLORS" :key="color" :class="{ active: activeQuery.color === color }" :style="{ '--query-color': color }" :aria-label="`Use color ${color}`" @click="activeQuery.color = color"></button>
                </div>
              </div>
              <div class="we-field">
                <label class="we-label">Y-axis</label>
                <div class="we-axis-toggle" aria-label="Series Y-axis">
                  <button :class="{ active: activeQuery.axis !== 'right' }" @click="activeQuery.axis = 'left'">Left</button>
                  <button :class="{ active: activeQuery.axis === 'right' }" @click="activeQuery.axis = 'right'">Right</button>
                </div>
              </div>
            </div>
          </section>

          <section class="we-config-section">
            <div class="we-section-heading"><span>02</span><div><strong>Build query {{ activeQuery.ref_id }}</strong><small>Define what this line should answer</small></div></div>
            <div v-if="availableVars.length" class="we-vars">
              <span class="we-vars-label">Dashboard variables</span>
              <button v-for="t in availableVars" :key="t" class="we-var-chip" :title="source === 'metrics' ? 'Insert into query' : 'Use in a filter value'" @click="insertVar(t)">{{ t }}</button>
            </div>
            <template v-if="source === 'metrics'">
              <PromqlEditor :key="activeQueryId" v-model="promql" :rows="5" placeholder='sum(rate(http_requests_total{service_name="$service"}[5m]))' />
              <div class="we-nl">
                <input v-model="nlText" class="we-input" placeholder="Describe the metric you want" @keyup.enter="applyNl" />
                <button class="we-nl-btn" :disabled="nlBusy" @click="applyNl">{{ nlBusy ? 'Working…' : 'Generate' }}</button>
              </div>
              <p v-if="nlError" class="we-nl-error" role="alert">{{ nlError }}</p>
            </template>
            <template v-else-if="source === 'spans'">
              <div class="we-apm-builder">
                <div v-if="widgetType === 'timeseries' || widgetType === 'heatmap' || widgetType === 'histogram'" class="we-apm-block">
                  <div class="we-subheading"><div><strong>APM signal</strong><small>Choose the request behavior this series measures</small></div><span>RED</span></div>
                  <div class="we-apm-metrics" role="radiogroup" aria-label="APM signal">
                    <button
                      v-for="metric in APM_METRICS"
                      :key="metric.value"
                      class="we-apm-metric"
                      :class="{ active: apmMetric === metric.value }"
                      role="radio"
                      :aria-checked="apmMetric === metric.value"
                      @click="apmMetric = metric.value"
                    >
                      <span><strong>{{ metric.label }}</strong><small>{{ metric.note }}</small></span>
                      <em>{{ metric.unit }}</em>
                    </button>
                  </div>
                  <div class="we-field">
                    <label class="we-label">Split series by</label>
                    <select v-model="groupBy" class="we-input">
                      <option v-for="option in APM_GROUPS" :key="option.value" :value="option.value">{{ option.label }}</option>
                    </select>
                    <small class="we-field-help">Use status code to compare 2xx, 4xx, and 5xx traffic as separate lines.</small>
                  </div>
                </div>

                <div class="we-apm-block">
                  <div class="we-subheading"><div><strong>Scope requests</strong><small>Start with a common incident filter, then refine it below</small></div></div>
                  <div class="we-apm-presets">
                    <button
                      v-for="preset in APM_PRESETS"
                      :key="preset.id"
                      :class="{ active: isApmPresetActive(preset) }"
                      @click="applyApmPreset(preset)"
                    >{{ isApmPresetActive(preset) ? '✓ ' : '+ ' }}{{ preset.label }}</button>
                  </div>
                </div>

                <div class="we-apm-block">
                  <div class="we-subheading"><div><strong>Span filters</strong><small>Filter by service, endpoint, method, exact status code, duration, or attributes</small></div></div>
                  <QueryBuilder v-model:filters="builderFilters" />
                </div>
                <div v-if="widgetType === 'bar' || widgetType === 'pie'" class="we-field">
                  <label class="we-label">Group by</label>
                  <input v-model="groupBy" class="we-input mono" placeholder="service_name" />
                </div>
              </div>
            </template>
            <template v-else>
              <QueryBuilder v-model:filters="builderFilters" />
              <div v-if="widgetType === 'bar' || widgetType === 'pie'" class="we-field">
                <label class="we-label">Group by</label>
                <input v-model="groupBy" class="we-input mono" placeholder="service_name" />
              </div>
            </template>
          </section>

          <section class="we-config-section">
            <div class="we-section-heading"><span>03</span><div><strong>Query options</strong><small>Control resolution and result size for {{ activeQuery.ref_id }}</small></div></div>
            <div v-if="widgetType === 'scatter'" class="we-options">
              <div class="we-field"><label class="we-label" for="we-scatter-x">X field</label><input id="we-scatter-x" v-model="activeQuery.x_field" class="we-input mono" :placeholder="source === 'logs' ? 'body.bytes' : 'attributes.http.request.body.size'" /></div>
              <div class="we-field"><label class="we-label" for="we-scatter-y">Y field</label><input id="we-scatter-y" v-model="activeQuery.y_field" class="we-input mono" :placeholder="source === 'logs' ? 'body.duration_ms' : 'duration_ms'" /></div>
              <small class="we-field-help">Both values come from the same event. Non-numeric and missing pairs are excluded. APM supports duration_ms, duration_ns, http_status_code, and attributes.&lt;name&gt;. Logs support log.&lt;name&gt;, resource.&lt;name&gt;, and body.&lt;json.path&gt;.</small>
            </div>
            <p v-if="widgetType === 'log-patterns'" class="we-field-help">All matching severities are included. Numbers and UUIDs are normalized; other text stays distinct. Shares use all matching events, not just the displayed patterns.</p>
            <p v-if="widgetType === 'state-timeline'" class="we-field-help">Use a discrete metric such as up. Each returned series gets a row. Configure value-to-state mappings under Panel options. Missing samples remain gaps.</p>
            <div class="we-options">
              <div class="we-field">
                <label class="we-label">Time range</label>
                <select v-model.number="timeRangeMinutes" class="we-input mono">
                  <option :value="5">5m</option><option :value="15">15m</option><option :value="60">1h</option>
                  <option :value="360">6h</option><option :value="1440">24h</option><option :value="10080">7d</option>
                </select>
              </div>
              <div v-if="source !== 'metrics' && (widgetType === 'timeseries' || widgetType === 'heatmap' || widgetType === 'histogram' || widgetType === 'counter')" class="we-field">
                <label class="we-label">Interval</label>
                <select v-model="interval" class="we-input mono">
                  <option value="1s">1s</option><option value="10s">10s</option><option value="1m">1m</option>
                  <option value="5m">5m</option><option value="15m">15m</option><option value="1h">1h</option>
                </select>
              </div>
              <div v-if="['bar', 'pie', 'table', 'log-patterns', 'scatter'].includes(widgetType)" class="we-field">
                <label class="we-label">Result limit</label>
                <input v-model.number="limit" type="number" min="1" :max="widgetType === 'scatter' ? 2000 : widgetType === 'log-patterns' ? 50 : 100" class="we-input mono" />
              </div>
            </div>
          </section>
        </div>

        <div v-else class="we-config-scroll">
          <section class="we-config-section">
            <div class="we-section-heading"><span>01</span><div><strong>Visualization</strong><small>Choose how the result should read</small></div></div>
            <div class="we-viz-list">
              <button v-for="v in VIZ" :key="v.type" class="we-viz-card" :class="{ active: widgetType === v.type }" @click="widgetType = v.type">
                <span class="we-viz-glyph">{{ v.glyph }}</span>
                <span><strong>{{ v.label }}</strong><small>{{ v.note }}</small></span>
                <span class="we-viz-check">{{ widgetType === v.type ? '✓' : '' }}</span>
              </button>
            </div>
          </section>

          <section class="we-config-section">
            <div class="we-section-heading"><span>02</span><div><strong>Panel options</strong><small>Add context and format values</small></div></div>
            <div class="we-field">
              <label class="we-label">Description</label>
              <textarea v-model="description" class="we-input" rows="3" placeholder="Explain what this panel shows and why it matters"></textarea>
            </div>
            <template v-if="widgetType === 'scatter'">
              <div class="we-field"><label class="we-label" for="we-x-label">X-axis label</label><input id="we-x-label" v-model="xLabel" class="we-input" :placeholder="activeQuery.x_field" /></div>
              <div class="we-field"><label class="we-label" for="we-y-label">Y-axis label</label><input id="we-y-label" v-model="yLabel" class="we-input" :placeholder="activeQuery.y_field" /></div>
              <div class="we-field"><label class="we-label" for="we-x-unit">X-axis unit</label><input id="we-x-unit" v-model="xUnit" class="we-input" placeholder="bytes, KB, items" /></div>
            </template>
            <div v-if="widgetType === 'state-timeline'" class="we-field">
              <label class="we-label">Value-to-state mappings</label>
              <div v-for="(state, i) in states" :key="i" class="we-state-mapping">
                <input v-model.number="state.value" type="number" step="any" class="we-input" :aria-label="`State ${i + 1} value`" />
                <input v-model="state.label" class="we-input" :aria-label="`State ${i + 1} name`" />
                <select v-model="state.color" class="we-input" :aria-label="`State ${i + 1} color`"><option v-for="c in STATE_COLORS" :key="c" :value="c">{{ c }}</option></select>
                <button type="button" class="we-add-query" :aria-label="`Remove state ${i + 1}`" @click="states.splice(i, 1)">×</button>
              </div>
              <button type="button" class="we-add-query" :disabled="states.length >= 20" @click="states.push({ value: states.length ? Math.max(...states.map(s => s.value)) + 1 : 0, label: 'New state', color: 'blue' })">+ Add state</button>
              <small v-if="statesError" role="alert" class="we-field-help">{{ statesError }}</small>
              <small class="we-field-help">Unmapped numbers show their value. No data always stays gray.</small>
            </div>
            <div class="we-field">
              <label class="we-label" for="we-value-unit">{{ widgetType === 'histogram' ? 'X-axis unit' : 'Unit' }}</label>
              <input id="we-value-unit" v-model="unit" class="we-input mono" :placeholder="widgetType === 'histogram' ? 'events/s, ms, bytes' : 'req/s, ms, %, B/s'" :aria-describedby="widgetType === 'histogram' ? 'we-value-unit-help' : undefined" />
              <small v-if="widgetType === 'histogram'" id="we-value-unit-help" class="we-field-help">Custom unit for bucket values and tooltips. The y-axis counts samples. This labels the values without converting them; leave blank for numbers only.</small>
            </div>
            <template v-if="widgetType === 'pie'">
              <div class="we-field">
                <label class="we-label" for="we-pie-style">Pie style</label>
                <select id="we-pie-style" v-model="pieStyle" class="we-input"><option value="donut">Donut · total in the center</option><option value="pie">Pie · full circle</option></select>
              </div>
              <div v-if="source === 'metrics'" class="we-field">
                <label class="we-label" for="we-pie-calculation">Value per series</label>
                <select id="we-pie-calculation" v-model="pieCalculation" class="we-input"><option value="last">Last non-null value</option><option value="mean">Mean</option><option value="sum">Sum of samples</option></select>
                <small class="we-field-help">One slice per returned series. Use a grouped query to compare services or categories. Sum adds samples; it does not calculate a counter increase.</small>
              </div>
              <div class="we-field">
                <label class="we-label" for="we-pie-sort">Slice order</label>
                <select id="we-pie-sort" v-model="pieSort" class="we-input"><option value="descending">Largest first</option><option value="ascending">Smallest first</option><option value="none">Query order</option></select>
              </div>
              <div class="we-field">
                <label class="we-label" for="we-pie-legend">Legend position</label>
                <select id="we-pie-legend" v-model="pieLegendPosition" class="we-input"><option value="right">Right</option><option value="bottom">Bottom</option></select>
                <small class="we-field-help">Shows names, values, and percentages. Highlight a slice with the legend; press Escape to clear. Narrow panels place the legend below the chart.</small>
              </div>
            </template>
            <div v-if="widgetType === 'histogram'" class="we-field">
              <label class="we-label" for="we-histogram-buckets">Value buckets</label>
              <input id="we-histogram-buckets" v-model.number="histogramBucketCount" class="we-input mono" type="number" min="2" max="50" step="1" />
              <small class="we-field-help">Counts returned query samples in each value range. For APM, these are interval aggregates, not individual spans. All visible series are combined.</small>
            </div>
            <div v-if="widgetType === 'timeseries'" class="we-field">
              <label class="we-label" for="we-line-layout">Line layout</label>
              <select id="we-line-layout" class="we-input" :value="displayMode" @change="setDisplayMode(($event.target as HTMLSelectElement).value as 'lines' | 'stacked-lines')">
                <option value="lines">Lines</option>
                <option value="stacked-lines">Stacked lines</option>
              </select>
              <small class="we-field-help">Stacks matching timestamps; series with smaller averages sit underneath.</small>
            </div>
            <div v-if="widgetType === 'timeseries'" class="we-field">
              <label class="we-label" for="we-legend-mode">Legend</label>
              <select id="we-legend-mode" class="we-input" v-model="legendMode">
                <option value="list">Compact list</option>
                <option value="table">Statistics table</option>
              </select>
              <small class="we-field-help">Click a series to isolate it. Ctrl/⌘-click to compare several.</small>
            </div>
            <label v-if="widgetType === 'timeseries'" class="we-fill-option">
              <input v-model="fill" type="checkbox" />
              <span><strong>{{ displayMode === 'stacked-lines' ? 'Fill between lines' : 'Fill under lines' }}</strong><small>{{ displayMode === 'stacked-lines' ? 'Fill each layer to the line below it.' : 'Shade each series down to the x-axis.' }}</small></span>
            </label>
          </section>

          <section class="we-config-section">
            <div class="we-section-heading"><span>03</span><div><strong>Grid placement</strong><small>Set the starting panel footprint</small></div></div>
            <div class="we-options">
              <div class="we-field">
                <label class="we-label">Width / 12 columns</label>
                <select v-model.number="colSpan" class="we-input mono">
                  <option :value="2">2</option><option :value="3">3</option><option :value="4">4</option>
                  <option :value="6">6</option><option :value="8">8</option><option :value="12">12</option>
                </select>
              </div>
              <div class="we-field">
                <label class="we-label">Height / rows</label>
                <select v-model.number="rowSpan" class="we-input mono">
                  <option :value="1">1</option><option :value="2">2</option><option :value="3">3</option><option :value="4">4</option>
                </select>
              </div>
            </div>
          </section>
        </div>
      </aside>
    </div>
  </div>
</template>

<style scoped src="../../styles/widgets/WidgetEditor.css"></style>
<style scoped>
.we-state-mapping { display: grid; grid-template-columns: 65px minmax(80px, 1fr) 90px 28px; gap: 6px; margin-bottom: 8px; }
@media (max-width: 480px) { .we-state-mapping { grid-template-columns: 60px minmax(60px, 1fr); } }
</style>
