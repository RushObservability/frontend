<script lang="ts">
const clock = new Intl.DateTimeFormat('en-US', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3 })
const date = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
const range = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZoneName: 'short' })
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useApi } from '../composables/useApi'
import { isErrorStatus } from '../lib/spanStatus'
import { formatSpanDuration, spanStatusClass } from '../lib/traceWaterfall'
import type { FunnelEntrySpan, FunnelResult } from '../types'
import DataTable from './DataTable.vue'
import DetailDrawer from './DetailDrawer.vue'
import EmptyState from './EmptyState.vue'

const props = defineProps<{ result: FunnelResult; step: number; dropOff?: boolean }>()
const { funnelTraces } = useApi()
const query = computed(() => props.dropOff ? props.result.drop_off_query : props.result.step_query)
const current = computed(() => props.result.steps[props.step - 1])
const previous = computed(() => props.result.steps[props.step - 2])
const count = computed(() => (props.dropOff ? current.value?.drop_off : current.value?.count) ?? 0)
const noun = computed(() => count.value === 1 ? 'trace' : 'traces')
const label = computed(() => {
  const action = props.dropOff ? `dropped ${noun.value} before` : `${noun.value} that reached`
  return `View ${count.value.toLocaleString()} ${action} step ${props.step}, ${current.value?.label}`
})
const open = ref(false)
const list = ref<HTMLElement | null>(null)
const rows = shallowRef<FunnelEntrySpan[]>([])
const cursor = ref<string | null>(null)
const loading = ref(false)
const error = ref('')
const changed = ref(false)
let active: AbortController | undefined

function close() {
  active?.abort()
  open.value = false
}

watch(() => props.result, close)
onBeforeUnmount(close)

function show() {
  rows.value = []
  cursor.value = null
  open.value = true
  void load()
}

async function load() {
  if (!query.value) return
  const offset = rows.value.length
  // Retry and Load more can disappear while the drawer still owns keyboard focus.
  list.value?.focus({ preventScroll: true })
  const controller = new AbortController()
  active = controller
  loading.value = true
  error.value = ''
  changed.value = false
  try {
    const page = await funnelTraces(props.result.funnel_id, props.dropOff ? 'drop-offs' : 'traces',
      query.value, props.step, cursor.value, controller.signal)
    if (controller.signal.aborted) return
    rows.value = rows.value.concat(page.rows)
    cursor.value = page.next_cursor
    if (offset && page.rows.length) {
      await nextTick()
      if (!controller.signal.aborted) list.value?.querySelectorAll('a')[offset]?.focus()
    }
  } catch (e) {
    if (controller.signal.aborted) return
    changed.value = (e as { status?: number }).status === 409
    error.value = changed.value ? 'The funnel changed. Reload the report before inspecting this step.' : (e as Error).message
  } finally {
    if (!controller.signal.aborted) loading.value = false
  }
}
</script>

<template>
  <template v-if="result.ordered && query && current && count > 0 && (!dropOff || previous)">
    <button type="button" class="trace-link" :class="{ 'step-count': !dropOff }" aria-haspopup="dialog" @click="show" :aria-label="label">
      <slot>{{ count.toLocaleString() }}</slot><svg v-if="dropOff" viewBox="0 0 16 16" aria-hidden="true"><path d="m6 3 5 5-5 5"/></svg>
    </button>
    <DetailDrawer :open="open" :label="dropOff ? 'Dropped traces' : 'Traces at step ' + step" size="medium" @close="close">
      <div class="traces">
        <header>
          <div class="title">
            <h2>{{ dropOff ? 'Drop-off at step' : 'Traces at step' }} {{ step }}</h2>
            <button type="button" :aria-label="dropOff ? 'Close dropped traces' : 'Close step traces'" @click="close">
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3 3 10 10M3 13 13 3"/></svg>
            </button>
          </div>
          <p v-if="dropOff && previous"><strong>{{ count.toLocaleString() }} {{ noun }}</strong>
            reached <b>{{ previous.label }}</b> but didn’t reach <b>{{ current.label }}</b> in order.</p>
          <p v-else><strong>{{ count.toLocaleString() }} {{ noun }}</strong> reached <b>{{ current.label }}</b>.</p>
          <p class="window">{{ range.formatRange(new Date(query.from), new Date(query.to)) }}</p>
        </header>
        <div ref="list" class="list" tabindex="-1">
          <DataTable v-if="rows.length" bare>
            <caption>Funnel entry spans, newest first</caption>
            <thead><tr><th scope="col">Started</th><th scope="col">Entry span / Trace ID</th><th scope="col">Status</th><th scope="col">Duration</th></tr></thead>
            <tbody>
              <tr v-for="row in rows" :key="row.trace_id">
                <td><time>{{ clock.format(row.timestamp / 1e6) }}</time><small>{{ date.format(row.timestamp / 1e6) }}</small></td>
                <td>
                  <RouterLink :to="{ name: 'trace', params: { traceId: row.trace_id }, query: { span: row.span_id || undefined } }"
                    target="_blank" rel="noopener" :aria-label="'Open trace ' + row.trace_id + ' in a new tab'">
                    <span class="operation" :title="[row.service_name, row.http_method, row.http_path || row.span_name].filter(Boolean).join(' ')">
                      <b>{{ row.service_name }}</b> {{ row.http_method }} {{ row.http_path || row.span_name }}
                    </span>
                    <span class="trace-id">{{ row.trace_id }}<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 12 12 4M4 4h8v8"/></svg></span>
                  </RouterLink>
                </td>
                <td :class="spanStatusClass(row.status, row.http_status_code)">{{ row.http_status_code || (isErrorStatus(row.status) ? 'Error' : '—') }}</td>
                <td>{{ formatSpanDuration(row.duration_ns) }}</td>
              </tr>
            </tbody>
          </DataTable>
          <EmptyState v-if="loading" compact tone="loading" title="Loading traces" />
          <EmptyState v-else-if="error" compact tone="error" title="Could not load traces" :description="error">
            <template v-if="!changed" #action><button type="button" @click="load">Retry</button></template>
          </EmptyState>
          <EmptyState v-else-if="!rows.length" :title="dropOff ? 'No dropped traces found' : 'No matching traces found'" description="Trace data may have changed. Refresh the funnel to update its counts." />
          <p v-else-if="!cursor && rows.length !== count" class="notice" role="status">Trace data changed since this run. Refresh the funnel to update its counts.</p>
        </div>
        <footer v-if="rows.length">
          <span role="status">{{ rows.length.toLocaleString() }} {{ rows.length === 1 ? 'trace' : 'traces' }} shown</span>
          <button v-if="cursor && !error" type="button" :disabled="loading" @click="load">Load more</button>
        </footer>
      </div>
    </DetailDrawer>
  </template>
  <slot v-else>{{ count.toLocaleString() }}</slot>
</template>

<style scoped src="../styles/components/FunnelTraceList.css"></style>
