<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import DataTable from '../DataTable.vue'
import { formatSample, seriesLabels, summarizePoints } from '../../lib/chartPresentation'

const props = defineProps<{
  items: Array<{ name: string; color: string; pts: [number, number][]; legendValue?: number; dashed?: boolean }>
  selected: number[]
  values?: (number | undefined)[]
  unit: string
  mode?: 'list' | 'table'
  shared?: boolean
}>()
const emit = defineEmits<{
  select: [index: number, multi: boolean]
  highlight: [index: number | null]
  reset: []
}>()

const table = ref(props.mode === 'table')
watch(() => props.mode, mode => { table.value = mode === 'table' })
const interactive = computed(() => props.items.length > 1 && !props.shared)
const columns = { name: 'Series', last: 'Last', min: 'Min', mean: 'Mean', max: 'Max' }
type Column = keyof typeof columns
const sort = ref<Column | null>(null)
const ascending = ref(false)
function sortBy(key: Column) {
  ascending.value = sort.value === key ? !ascending.value : key === 'name'
  sort.value = key
}
const items = computed(() => {
  const labels = seriesLabels(props.items.map(s => s.name))
  return props.items.map((s, index) => {
    const stats = summarizePoints(s.pts)
    return {
      ...stats, index, name: labels[index]!, title: s.name, color: s.color, dashed: s.dashed,
      current: s.legendValue ?? stats.last,
    }
  })
})
const rows = computed(() => {
  const key = sort.value
  if (!key) return items.value
  return [...items.value].sort((a, b) => {
    const x = a[key], y = b[key]
    if (x == null || y == null) return Number(x == null) - Number(y == null)
    const delta = typeof x === 'number' ? x - Number(y) : x.localeCompare(String(y), undefined, { numeric: true })
    return ascending.value ? delta : -delta
  })
})
function formatted(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return '—'
  return formatSample.format(value) + (props.unit && props.unit !== '%' ? ' ' : '') + props.unit
}
function visible(index: number) { return !props.selected.length || props.selected.includes(index) }
function select(event: MouseEvent, index: number) {
  if (interactive.value) emit('select', index, event.ctrlKey || event.metaKey)
}
function toggleMode() {
  table.value = !table.value
  emit('highlight', null)
}
function title(name: string) {
  return interactive.value ? `${name}\nClick to isolate or restore. Ctrl/⌘-click to toggle.` : name
}
</script>

<template>
  <div class="ts-legend" :class="{ 'is-table': table, 'ts-legend--inspecting': values, 'ts-legend--shared': shared }"
    role="group" aria-label="Chart values" @pointerleave="emit('highlight', null)" @focusout="emit('highlight', null)"
    @keydown.esc="selected.length && emit('reset')">
    <div v-if="!shared" class="legend-actions">
      <button v-if="selected.length" type="button" title="Show all series" @click="emit('reset')">Show all</button>
      <button type="button" class="legend-mode" :aria-pressed="table" aria-label="Series statistics" :title="table ? 'Show compact legend' : 'Show series statistics'" @click="toggleMode">
        <svg v-if="!table" width="15" height="15" viewBox="0 0 16 16" stroke="currentColor" fill="none" stroke-width="1.3" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="1.3"/><path d="M2 6h12M2 10h12M7 6v7"/></svg>
        <svg v-else width="15" height="15" viewBox="0 0 16 16" stroke="currentColor" fill="none" stroke-width="1.5" aria-hidden="true"><path d="M1 4h3m2 0h9M1 8h3m2 0h9M1 12h3m2 0h9"/></svg>
      </button>
    </div>
    <DataTable v-if="table" bare class="legend-stats">
      <thead><tr>
        <th v-for="(label, key) in columns" :key="key" :aria-sort="sort === key ? (ascending ? 'ascending' : 'descending') : 'none'">
          <button type="button" @click="sortBy(key)">{{ label }}<span v-if="sort === key" aria-hidden="true">{{ ascending ? ' ↑' : ' ↓' }}</span></button>
        </th>
      </tr></thead>
      <tbody>
        <tr v-for="row in rows" :key="row.index" :class="{ muted: !visible(row.index) }" @pointerenter="emit('highlight', row.index)" @pointerleave="emit('highlight', null)">
          <td>
            <button type="button" class="ts-legend-item" :disabled="!interactive" :title="title(row.title)" :aria-pressed="interactive ? visible(row.index) : undefined"
              @focus="emit('highlight', row.index)" @click="select($event, row.index)">
              <span class="ts-legend-dot" :class="{ dashed: row.dashed }" :style="{ borderColor: row.color }"></span>
              <span class="ts-legend-name">{{ row.name }}</span>
              <span v-if="values" class="ts-legend-val">{{ formatted(values[row.index]) }}</span>
            </button>
          </td>
          <td v-for="key in (['last', 'min', 'mean', 'max'] as const)" :key="key">{{ formatted(row[key]) }}</td>
        </tr>
      </tbody>
    </DataTable>
    <div v-else class="legend-items">
      <button v-for="item in items" :key="item.index" type="button" class="ts-legend-item"
        :disabled="!interactive" :aria-pressed="interactive ? visible(item.index) : undefined" :title="title(item.title)"
        @pointerenter="emit('highlight', item.index)" @pointerleave="emit('highlight', null)"
        @focus="emit('highlight', item.index)" @click="select($event, item.index)">
        <span class="ts-legend-dot" :class="{ dashed: item.dashed }" :style="{ borderColor: item.color }"></span>
        <span class="ts-legend-name">{{ item.name }}</span>
        <span class="ts-legend-val" :data-width="formatted(item.current)">
          <span>{{ formatted(values ? values[item.index] : item.current) }}</span>
        </span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.ts-legend {
  flex: none;
  display: flex;
  align-items: stretch;
  gap: 4px;
  padding-top: 4px;
  color: var(--text-secondary);
  font: 500 12px/1.25 var(--font-ui);
  font-variant-numeric: tabular-nums;
  min-width: 0;
  /* Leave room for the plot and scroll by complete legend rows. */
  max-height: min(38%, 112px);
  max-height: clamp(28px, calc(round(down, 38% - 4px, 24px) + 4px), 100px);
}
.ts-legend--shared:not(.ts-legend--inspecting) { visibility: hidden; }
.legend-items { display:flex; flex-wrap:wrap; align-content:start; gap:0 8px; flex: 1; min-width:0; min-height:0; overflow:auto; scrollbar-width:thin; }
.legend-actions { order:1; align-self:flex-start; flex-shrink:0; display:flex; align-items:center; gap:4px; }
button { border:0; font:inherit; cursor:pointer; color:inherit; background:none; border-radius:3px; padding:0; }
button:not(:disabled):hover, button:focus-visible, .legend-mode[aria-pressed=true] { color:var(--text-primary); background:var(--bg-hover); }
button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset:-2px; }
button:disabled { opacity:1; cursor:default; }
.legend-actions button { display:grid; place-items:center; min-width:24px; height:24px; color:var(--text-muted); font-size:11px; }
.legend-actions button:first-child:not(.legend-mode) { color:var(--accent); padding:0 4px; }
.ts-legend-item { min-width:0; max-width:min(100%, 290px); display:inline-flex; gap:6px; padding:3px 5px; align-items:center; white-space:nowrap; height:24px; }
.ts-legend-dot { width:15px; border-top:3px solid; flex:none; border-radius:1px; }
.ts-legend-dot.dashed { border-top:2px dashed; }
.ts-legend-name { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.legend-items .ts-legend-val { display:grid; }
.legend-items .ts-legend-val span, .legend-items .ts-legend-val::before { grid-area: 1 / 1; }
.legend-items .ts-legend-val::before { content: attr(data-width); visibility: hidden; }
.ts-legend-val { color:var(--text-primary); font-weight:600; }
.ts-legend-item[aria-pressed=false], .muted td:not(:first-child) { color:var(--text-muted); }
.ts-legend-item[aria-pressed=false] .ts-legend-name { text-decoration: line-through; }
.ts-legend-item[aria-pressed=false] .ts-legend-dot { opacity: .3; }
.ts-legend-item[aria-pressed=false] .ts-legend-val { color: inherit; }
.is-table {
  max-height: clamp(56px, 47%, 232px);
  max-height: clamp(56px, calc(round(down, 47% - 6px, 25px) + 6px), 232px);
  border-top: 1px solid var(--border-subtle);
  margin-top: 6px;
}
.legend-stats { flex:1; min-width:0; overflow:auto; min-height:0; scrollbar-width:thin; }
.legend-stats :deep(.data-table) { min-width:0; font:inherit; font-variant-numeric:tabular-nums; }
.legend-stats :is(th, td) { height:25px; padding:0 7px; font-size:11px; font-weight:500; text-align:right; text-transform:none; letter-spacing:normal; white-space:nowrap; }
.legend-stats tr:not(.muted) td:not(:first-child) { color:var(--text-primary); }
.legend-stats th { background:var(--bg-surface); }
.legend-stats th button { min-height:25px; width:100%; text-align:inherit; color:var(--text-secondary); font-weight:650; }
.legend-stats :is(th, td):first-child { text-align:left; width:100%; padding-left:2px; }
.legend-stats tr:hover td { background:var(--bg-hover); }
.legend-stats .ts-legend-item { max-width:clamp(130px, 39cqw, 560px); }
</style>
