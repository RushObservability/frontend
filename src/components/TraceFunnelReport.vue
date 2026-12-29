<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useApi } from '../composables/useApi'
import { useAuth } from '../composables/useAuth'
import { useTimeRangePreference } from '../composables/useTimeRangePreference'
import type { Funnel, FunnelResult, FunnelStep } from '../types'
import FunnelTraceList from './FunnelTraceList.vue'
import DataTable from './DataTable.vue'
import EmptyState from './EmptyState.vue'
import TimePicker from './TimePicker.vue'

const props = defineProps<{ funnel: Funnel }>()
defineEmits<{ edit: []; delete: [] }>()
const { runFunnel } = useApi()
const { canWrite } = useAuth()
const minutes = useTimeRangePreference()
const refresh = ref(0)
const showFilters = ref(false)
const result = ref<FunnelResult | null>(null)
const error = ref('')

watch([() => props.funnel, minutes, refresh, canWrite], async ([funnel, range], _, onCleanup) => {
  result.value = null
  error.value = ''
  if (!canWrite.value) return
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  const now = Date.now()
  try {
    const data = await runFunnel(funnel.id, new Date(now - range * 60_000).toISOString(), new Date(now).toISOString(), controller.signal)
    if (!controller.signal.aborted) result.value = data
  } catch (e) {
    if (!controller.signal.aborted) error.value = (e as Error).message || 'Try a shorter time range.'
  }
}, { immediate: true })

const first = computed(() => result.value?.steps[0]?.count ?? 0)
const last = computed(() => result.value?.steps.at(-1)?.count ?? 0)
// Older query-api versions return independent counts and omit the ordered flag.
const rows = computed(() => props.funnel.steps.map((step, i) => {
  const count = result.value?.steps[i]?.count
  const previous = result.value?.steps[i - 1]?.count
  const change = count != null && previous != null ? count - previous : 0
  return { step, count, previous, change, i }
}))
const peak = computed(() => Math.max(0, ...rows.value.map(row => row.count ?? 0)))
const largestDrop = computed(() => {
  let drop
  for (const row of rows.value) {
    if (row.change < (drop?.change ?? 0)) drop = row
  }
  return drop
})

function percent(value: number, base: number) {
  return base ? ((value / base) * 100).toFixed(1) + '%' : '—'
}

function signed(value: number) {
  return value > 0 ? '+' : value < 0 ? '−' : ''
}

function filters(step: FunnelStep) {
  const { service_name: service, http_path_prefix: path, min_status_code: min, max_status_code: max } = step
  const conditions = []
  if (service) conditions.push('Service ' + service)
  if (path) conditions.push('Path starts with ' + path)
  if (min != null && max != null) conditions.push('HTTP ' + (min === max ? min : min + '–' + max))
  else if (min != null) conditions.push('HTTP ≥ ' + min)
  else if (max != null) conditions.push('HTTP ≤ ' + max)
  return conditions.join(' · ') || 'All traces'
}
</script>

<template>
  <section class="funnel-report" aria-labelledby="funnel-name">
    <header>
      <h2 id="funnel-name">{{ funnel.name }}</h2>
      <slot />
      <div v-if="canWrite" class="report-tools">
        <button class="filters" :title="showFilters ? 'Hide filters' : 'Show filters'"
          :aria-pressed="showFilters" @click="showFilters = !showFilters">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h5m4 0h9M3 18h9m4 0h5"/><circle cx="10" cy="6" r="2"/><circle cx="14" cy="18" r="2"/></svg>
          <span>{{ showFilters ? 'Hide filters' : 'Show filters' }}</span>
        </button>
        <TimePicker v-model="minutes" />
        <button aria-label="Refresh funnel" title="Refresh funnel" :disabled="!result && !error" @click="refresh++">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2 6M20 5v6h-6"/></svg>
        </button>
        <button aria-label="Edit funnel" title="Edit funnel" @click="$emit('edit')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5 4 4M4 20l5-1L21 7a2.8 2.8 0 0 0-4-4L5 15z"/></svg>
        </button>
        <button class="delete" aria-label="Delete funnel" title="Delete funnel" @click="$emit('delete')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/></svg>
        </button>
      </div>
    </header>

    <p v-if="!canWrite" class="notice">You need write access to run a funnel. You can review the step filters below.</p>
    <EmptyState v-else-if="error" compact tone="error" title="Could not run funnel" :description="error">
      <template #action><button class="retry" @click="refresh++">Retry</button></template>
    </EmptyState>
    <EmptyState v-else-if="!result" compact tone="loading" title="Counting matching traces" />
    <p v-else-if="!peak" class="notice" role="status">{{ result.ordered ? 'No traces matched step 1.' : 'No traces matched these steps.' }} Try a longer time range or check the filters.</p>
    <div v-else class="summary" role="status">
      <div class="comparison">
        <strong>{{ percent(last, first) }}</strong>
        <div>
          <h3>{{ result.ordered ? 'Conversion rate' : 'Final vs. first step' }}</h3>
          <p v-if="result.ordered">
            <FunnelTraceList :result="result" :step="result.steps.length" /> of
            <FunnelTraceList :result="result" :step="1" /> traces completed
          </p>
          <p v-else-if="first">{{ first.toLocaleString() }} → {{ last.toLocaleString() }} traces</p>
          <p v-else>No traces matched step 1</p>
        </div>
      </div>
      <div v-if="largestDrop" class="drop">
        <h3>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 6 7 7 4-4 7 9m0-7v7h-7"/></svg>
          Largest drop
        </h3>
        <p>
          <FunnelTraceList drop-off :result="result" :step="largestDrop.i + 1">
            <b>{{ (-largestDrop.change).toLocaleString() }} fewer {{ largestDrop.change === -1 ? 'trace' : 'traces' }}</b>
            ({{ percent(-largestDrop.change, largestDrop.previous!) }})
          </FunnelTraceList>
          <span>{{ funnel.steps[largestDrop.i - 1]!.label }} → {{ largestDrop.step.label }}</span>
        </p>
      </div>
      <p v-else>No decrease between steps</p>
    </div>

    <DataTable bare class="breakdown" :style="{ '--count-width': peak.toLocaleString().length + 'ch' }">
      <caption>Matching traces by funnel step</caption>
      <thead>
        <tr>
          <th scope="col">Step</th>
          <template v-if="result">
            <th scope="col">{{ result.ordered ? 'Traces reaching step' : 'Matching traces' }}</th>
            <th scope="col">% of step 1</th>
            <th scope="col">Vs. previous step</th>
          </template>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="row.i" :class="{ highlight: row === largestDrop }">
          <td>
            <div class="step">
              <span class="number">{{ row.i + 1 }}</span>
              <div>
                <b>{{ row.step.label }}</b>
                <p v-if="showFilters || !canWrite" class="criteria">{{ filters(row.step) }}</p>
              </div>
            </div>
          </td>
          <template v-if="result && row.count != null">
            <td>
              <div class="volume">
                <span aria-hidden="true" class="track"><span :style="{ width: (peak ? row.count / peak * 100 : 0) + '%' }" /></span>
                <b><FunnelTraceList :result="result" :step="row.i + 1" /></b><span class="compact-label">traces</span>
              </div>
            </td>
            <td>{{ percent(row.count, first) }}<span class="compact-label"> of step 1</span></td>
            <td>
              <FunnelTraceList drop-off v-if="row.previous != null" :result="result" :step="row.i + 1">
                {{ signed(row.change) }}{{ Math.abs(row.change).toLocaleString() }}
                <span v-if="row.previous" class="delta">({{ signed(row.change) }}{{ percent(Math.abs(row.change), row.previous) }})</span>
                <span class="compact-label"> vs. previous</span>
              </FunnelTraceList>
              <span v-else class="baseline">—</span>
            </td>
          </template>
        </tr>
      </tbody>
    </DataTable>
    <footer v-if="result">
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v.5"/></svg>
      <span v-if="result.ordered">Each trace counts once per step, in order. Steps use span start times. HTTP status filters use span end times.</span>
      <span v-else>Each step counts distinct traces independently. A trace can match a later step without matching an earlier one.</span>
    </footer>
  </section>
</template>

<style scoped src="../styles/components/TraceFunnelReport.css"></style>
