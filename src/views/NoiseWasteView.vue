<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useApi } from '../composables/useApi'
import { useTenant } from '../composables/useTenant'
import ReportRefresh from '../components/ReportRefresh.vue'
import DataTable from '../components/DataTable.vue'
import EmptyState from '../components/EmptyState.vue'
import TimePicker from '../components/TimePicker.vue'
import { candidateShare, checksBySignal, evidenceLink, findingSummary, formatBodyBytes, type WasteFinding, type WasteResponse } from '../lib/noiseWaste'
import { serviceLabel } from '../lib/telemetryQuality'

const api = useApi()
const route = useRoute()
const router = useRouter()
const { activeTenantName } = useTenant()
const validMinutes = (value: unknown) => { const n = Number(value); return Number.isInteger(n) && n >= 5 && n <= 10080 ? n : 1440 }
const minutes = ref(validMinutes(route.query.minutes))
const presets = [{ label: '1h', value: 60 }, { label: '6h', value: 360 }, { label: '24h', value: 1440 }, { label: '7d', value: 10080 }]
const view = ref(route.query.view === 'coverage' ? 'coverage' : 'recommendations')
const service = ref(typeof route.query.service === 'string' ? `service:${route.query.service}` : '*')
const signal = ref(['logs', 'traces', 'metrics'].includes(String(route.query.signal)) ? String(route.query.signal) : '*')
const selectedId = ref(typeof route.query.finding === 'string' ? route.query.finding : '')
const report = ref<WasteResponse | null>(null)
const loading = ref(false)
const error = ref('')
const page = ref(0)
const pageSize = 20
let generation = 0
let controller: AbortController | undefined
let disposed = false

const ruleMap = computed(() => new Map(report.value?.rules.map(r => [r.id, r]) ?? []))
const serviceOptions = computed(() => [...new Set([...(report.value?.services ?? []), ...(report.value?.findings.map(f => f.service) ?? [])])].sort())
const rankBy = ref(route.query.sort === 'share' ? 'share' : 'records')
const filtered = computed(() => {
  const findings = report.value?.findings.filter(f =>
    (service.value === '*' || `service:${f.service}` === service.value) && (signal.value === '*' || signal.value === f.signal)
  ) ?? []
  return rankBy.value === 'share' ? findings.sort((a, b) => candidateShare(b) - candidateShare(a)) : findings
})
const pages = computed(() => Math.max(1, Math.ceil(filtered.value.length / pageSize)))
const visible = computed(() => filtered.value.slice(page.value * pageSize, (page.value + 1) * pageSize))
const selected = computed(() => filtered.value.find(f => f.id === selectedId.value) ?? filtered.value[0])
const selectedRule = computed(() => selected.value ? ruleMap.value.get(selected.value.rule_id) : undefined)
const logBytesAvailable = computed(() => report.value?.sources.some(s => s.table === 'logs' && s.status === 'available'))
const unavailable = computed(() => report.value?.sources.filter(s => s.status !== 'available') ?? [])
const serviceCount = computed(() => report.value ? report.value.services.filter(Boolean).length + report.value.omitted_services : 0)
const groups = computed(() => report.value ? checksBySignal(report.value) : [])
const assessment = computed(() => {
  const checks = groups.value.flatMap(g => g.checks)
  const evaluated = checks.filter(c => c.evaluated > 0).length
  const limited = checks.filter(c => c.insufficient > 0 || !c.evaluated).length
  if (!evaluated) return 'No groups had enough data to run a check. Try a wider time range or review source coverage.'
  return limited
    ? `No evaluated group met a threshold. Coverage was limited for ${limited} of ${checks.length} checks.`
    : `No group met a threshold across all ${checks.length} checks.`
})
const detail = ref<HTMLElement>()
const list = ref<HTMLElement>()
function date(value: string): string { const d = new Date(value); return Number.isFinite(d.getTime()) ? d.toLocaleString() : 'Not available' }
function signalLabel(value: unknown): string { return value === 'logs' ? 'Logs' : value === 'traces' ? 'Traces' : 'Metrics' }
function sourceLabel(table: unknown): string { return ({ logs: 'Logs', spans: 'Traces', metrics_gauge: 'Gauge metrics', metrics_sum: 'Sum metrics', metrics_histogram: 'Histogram metrics', metrics_exp_histogram: 'Exponential histogram metrics', metrics_summary: 'Summary metrics' } as Record<string, string>)[String(table)] ?? String(table) }
function share(finding: WasteFinding): string { return `${candidateShare(finding).toLocaleString(undefined, { maximumFractionDigits: 1 })}%` }
function syncUrl() {
  void router.replace({ query: {
    ...route.query, minutes: String(minutes.value),
    view: view.value === 'coverage' ? 'coverage' : undefined,
    service: service.value === '*' ? undefined : service.value.slice(8),
    signal: signal.value === '*' ? undefined : signal.value,
    sort: rankBy.value === 'share' ? 'share' : undefined,
    finding: selectedId.value || undefined,
  } })
}
function alignSelection() {
  if (!filtered.value.some(f => f.id === selectedId.value)) selectedId.value = filtered.value[0]?.id ?? ''
  page.value = Math.max(0, Math.floor(filtered.value.findIndex(f => f.id === selectedId.value) / pageSize))
}
function filtersChanged() { selectedId.value = filtered.value[0]?.id ?? ''; page.value = 0; syncUrl() }
function clearFilters() { service.value = '*'; signal.value = '*'; filtersChanged() }
function selectFinding(finding: WasteFinding) {
  selectedId.value = finding.id; syncUrl()
  void nextTick(() => {
    if (!detail.value?.querySelector<HTMLElement>('.report-back')?.offsetWidth) return
    detail.value.focus({ preventScroll: true })
    detail.value.scrollIntoView({ block: 'start' })
  })
}
function backToList() {
  const row = list.value?.querySelector<HTMLElement>('[aria-pressed="true"]')
  row?.focus({ preventScroll: true })
  row?.scrollIntoView({ block: 'center' })
}
function changePage(value: number) { page.value = value; selectedId.value = visible.value[0]?.id ?? ''; syncUrl() }
function selectView(value: string) { view.value = value; syncUrl() }
function tabKey(event: KeyboardEvent) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const target = event.key === 'Home' ? 'recommendations' : event.key === 'End' ? 'coverage' : view.value === 'coverage' ? 'recommendations' : 'coverage'
  selectView(target); document.getElementById(`nw-tab-${target}`)?.focus()
}
async function load() {
  const request = ++generation
  controller?.abort(); controller = new AbortController()
  const own = controller
  report.value = null; error.value = ''; loading.value = true; page.value = 0
  try {
    const result = await api.getNoiseWaste(minutes.value, own.signal)
    if (disposed || generation !== request || own.signal.aborted) return
    report.value = result
    if (service.value !== '*' && !serviceOptions.value.some(s => `service:${s}` === service.value)) service.value = '*'
    alignSelection(); syncUrl()
  } catch (cause: unknown) {
    if (disposed || generation !== request || own.signal.aborted) return
    if (!(cause instanceof Error && cause.name === 'AbortError')) error.value = cause instanceof Error ? cause.message : 'Unable to analyze signal volume.'
  } finally { if (!disposed && request === generation) loading.value = false }
}
watch([minutes, activeTenantName], () => { void load() }, { immediate: true })
watch(minutes, syncUrl)
watch(() => route.query, query => {
  const nextMinutes = validMinutes(query.minutes)
  if (nextMinutes !== minutes.value) minutes.value = nextMinutes
  view.value = query.view === 'coverage' ? 'coverage' : 'recommendations'
  rankBy.value = query.sort === 'share' ? 'share' : 'records'
  service.value = typeof query.service === 'string' ? `service:${query.service}` : '*'
  signal.value = ['logs', 'traces', 'metrics'].includes(String(query.signal)) ? String(query.signal) : '*'
  selectedId.value = typeof query.finding === 'string' ? query.finding : ''
  if (report.value) alignSelection()
})
onBeforeUnmount(() => { disposed = true; generation++; controller?.abort() })
</script>

<template>
  <div class="report-page noise-waste-view">
    <header class="report-header">
      <h1>Noise &amp; waste</h1>
      <div class="report-controls">
        <TimePicker v-model="minutes" :presets="presets" />
        <ReportRefresh aria-label="Refresh report" :disabled="loading" @click="load" />
      </div>
      <p v-if="report" class="report-summary">
        {{ report.sampled_records.toLocaleString() }} sampled records<span v-if="serviceCount"> across {{ serviceCount.toLocaleString() }} {{ serviceCount === 1 ? 'service' : 'services' }}</span>
        <span class="report-time" :title="date(report.evaluated_at)">Updated {{ new Date(report.evaluated_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) }}</span>
      </p>
    </header>

    <EmptyState v-if="error" tone="error" icon="!" title="Advisor unavailable" :description="error" compact>
      <template #action><button class="report-button" @click="load">Try again</button></template>
    </EmptyState>
    <EmptyState v-if="loading" tone="loading" title="Checking logs, traces and metrics…" compact />
    <template v-if="report">
      <div v-if="report.partial" class="report-notice" role="status">
        <strong>Analysis incomplete</strong>
        <span v-if="unavailable.length">Couldn’t assess {{ unavailable.map(s => sourceLabel(s.table)).join(', ') }}.</span>
        <span v-if="report.omitted_findings">Additional recommendations outside the report limit — {{ report.omitted_findings.toLocaleString() }}.</span>
        <span v-if="report.omitted_services">Additional services outside the list — {{ report.omitted_services.toLocaleString() }}.</span>
      </div>
      <div class="report-panel">
        <div class="report-bar">
          <nav class="report-tabs" role="tablist" aria-label="Noise and waste views" @keydown="tabKey">
            <button id="nw-tab-recommendations" role="tab" aria-controls="nw-panel-recommendations"
              :aria-selected="view === 'recommendations'" :tabindex="view === 'recommendations' ? 0 : -1" @click="selectView('recommendations')">
              Recommendations <span class="report-count" aria-hidden="true">{{ report.finding_count.toLocaleString() }}</span>
            </button>
            <button id="nw-tab-coverage" role="tab" aria-controls="nw-panel-coverage"
              :aria-selected="view === 'coverage'" :tabindex="view === 'coverage' ? 0 : -1" @click="selectView('coverage')">
              Coverage &amp; method
            </button>
          </nav>
          <RouterLink class="report-link" :to="{ name: 'telemetry-quality', query: { minutes: String(minutes) } }">Telemetry quality <span aria-hidden="true">→</span></RouterLink>
        </div>

        <section v-show="view === 'recommendations'" id="nw-panel-recommendations" role="tabpanel" aria-labelledby="nw-tab-recommendations">
          <template v-if="report.findings.length">
            <div class="report-filters">
              <select v-model="service" aria-label="Filter recommendations by service" @change="filtersChanged">
                <option value="*">All services</option>
                <option v-for="name in serviceOptions" :key="name" :value="'service:' + name">{{ serviceLabel(name) }}</option>
              </select>
              <select v-model="signal" aria-label="Filter recommendations by signal" @change="filtersChanged">
                <option value="*">All signals</option>
                <option value="logs">Logs</option>
                <option value="traces">Traces</option>
                <option value="metrics">Metrics</option>
              </select>
              <label>Sort by
                <select v-model="rankBy" @change="filtersChanged">
                  <option value="records">Flagged count</option>
                  <option value="share">Sample share</option>
                </select>
              </label>
              <span v-if="filtered.length" class="report-range" role="status">{{ page * pageSize + 1 }}–{{ page * pageSize + visible.length }} of {{ filtered.length }}</span>
            </div>
            <div v-if="filtered.length" class="report-layout">
              <div ref="list" class="report-list nw-list">
                <DataTable bare>
                  <thead>
                    <tr><th>Recommendation</th><th class="report-flagged">Flagged</th><th class="report-share">Sample share</th></tr>
                  </thead>
                  <tbody>
                    <tr v-for="finding in visible" :key="finding.id" class="report-row nw-finding" :class="{ 'is-selected': selected?.id === finding.id }" @click="selectFinding(finding)">
                      <td>
                        <button :aria-pressed="selected?.id === finding.id">
                          <strong>{{ ruleMap.get(finding.rule_id)?.title ?? finding.rule_id }}</strong>
                          <span class="report-service" :title="serviceLabel(finding.service)">{{ serviceLabel(finding.service) }}</span>
                          <span class="report-signal">{{ signalLabel(finding.signal) }}</span>
                          <span v-if="finding.subject" class="report-subject" :title="finding.subject">{{ finding.subject }}</span>
                        </button>
                      </td>
                      <td class="report-number">{{ finding.candidate_records.toLocaleString() }}</td>
                      <td>
                        <div class="report-meter">
                          <span class="report-track" aria-hidden="true"><span :style="{ width: candidateShare(finding) + '%' }"></span></span>
                          <span class="report-number">{{ share(finding) }}</span>
                        </div>
                      </td>
                    </tr>
                  </tbody>
                </DataTable>
                <div v-if="pages > 1" class="report-pagination nw-pagination">
                  <button class="report-button" :disabled="page === 0" @click="changePage(page - 1)">Previous</button>
                  <span>{{ page + 1 }} / {{ pages }}</span>
                  <button class="report-button" :disabled="page + 1 >= pages" @click="changePage(page + 1)">Next</button>
                </div>
              </div>

              <section v-if="selected && selectedRule" ref="detail" class="report-detail nw-detail" tabindex="-1" aria-label="Selected recommendation" aria-live="polite">
                <button class="report-back" @click="backToList"><span aria-hidden="true">← </span>Back to recommendations</button>
                <p class="report-detail-service nw-detail-service">{{ serviceLabel(selected.service) }} <span>· {{ sourceLabel(selected.source) }}</span></p>
                <h2>{{ selectedRule.title }}</h2>
                <p v-if="selected.confidence === 'strong'" class="nw-confidence">Strong duplicate evidence</p>
                <div class="report-impact nw-impact">
                  <strong>{{ share(selected) }}</strong>
                  <span>{{ findingSummary(selected) }}</span>
                </div>
                <p v-if="selected.candidate_body_bytes !== null" class="nw-bytes">{{ formatBodyBytes(selected.candidate_body_bytes) }} uncompressed · sampled log bodies only</p>
                <dl v-if="selected.signal === 'metrics'">
                  <template v-for="fact in selected.evidence" :key="fact.label"><dt>{{ fact.label }}</dt><dd>{{ fact.value }}</dd></template>
                </dl>
                <h3>Suggested change</h3>
                <p>{{ selectedRule.recommendation }}</p>
                <h3>Before changing collection</h3>
                <p>{{ selectedRule.safeguard }}</p>
                <details :key="selected.id">
                  <summary>Detection threshold &amp; evidence</summary>
                  <p>{{ selectedRule.threshold }}</p>
                  <dl>
                    <template v-if="selected.signal !== 'metrics'">
                      <template v-for="fact in selected.evidence" :key="fact.label"><dt>{{ fact.label }}</dt><dd>{{ fact.value }}</dd></template>
                    </template>
                    <dt>First in sample</dt><dd>{{ date(selected.first_observed) }}</dd>
                    <dt>Last in sample</dt><dd>{{ date(selected.last_observed) }}</dd>
                  </dl>
                </details>
                <RouterLink class="report-button report-open" :to="evidenceLink(selected, report)">
                  {{ selected.signal === 'metrics' ? 'Open metric' : 'Explore service data' }} <span aria-hidden="true">→</span>
                </RouterLink>
              </section>
            </div>
            <EmptyState v-else title="No recommendations match these filters" compact>
              <template #action><button class="report-button" @click="clearFilters">Clear filters</button></template>
            </EmptyState>
            <p class="report-note">Checks can flag the same record more than once. Counts describe the sample only. Collection settings stay unchanged.</p>
          </template>
          <div v-else-if="report.sampled_records" class="report-intro">
            <h2>No recommendations in this sample</h2>
            <p>{{ assessment }}</p>
          </div>
          <EmptyState v-else title="No telemetry assessed" description="Try a wider time range or review which sources were available." compact>
            <template #action><button class="report-button" @click="selectView('coverage')">Review coverage</button></template>
          </EmptyState>
        </section>

        <section v-show="view === 'coverage'" id="nw-panel-coverage" role="tabpanel" aria-labelledby="nw-tab-coverage">
          <div class="report-intro">
            <h2>Source coverage</h2>
            <p>Up to {{ report.sample_limit_per_source.toLocaleString() }} records per source from {{ date(report.from) }} to {{ date(report.to) }}.</p>
          </div>
          <DataTable bare class="report-sources" :rows="report.sources" row-key="table" :columns="[
            { key: 'table', label: 'Source' }, { key: 'status', label: 'Status' },
            { key: 'sampled_records', label: 'Sampled', align: 'right' }, { key: 'capped', label: 'Cap reached', align: 'right' },
          ]">
            <template #cell-table="{ value }">{{ sourceLabel(value) }}</template>
            <template #cell-status="{ value }">{{ value === 'available' ? 'Available' : 'Unavailable · not evaluated' }}</template>
            <template #cell-sampled_records="{ row, value }">{{ row.status === 'available' ? Number(value).toLocaleString() : '—' }}</template>
            <template #cell-capped="{ row, value }">{{ row.status !== 'available' ? '—' : value ? 'Yes' : 'No' }}</template>
          </DataTable>
          <p v-if="logBytesAvailable" class="report-note">{{ formatBodyBytes(report.sampled_log_body_bytes) }} of uncompressed log bodies sampled. This excludes attributes, indexes, compression and storage overhead.</p>
          <p v-else class="report-note">Log body bytes were not evaluated because the log source was unavailable.</p>
          <details class="report-method">
            <summary>How sampling works</summary>
            <p>{{ report.methodology }}</p>
            <p>{{ report.cache_hit ? 'Cached assessment' : 'Assessed' }} {{ date(report.evaluated_at) }}. Results are cached for up to {{ report.cache_ttl_seconds }} seconds.</p>
          </details>
        </section>

        <section v-if="view === 'coverage' || (!report.findings.length && report.sampled_records)" aria-label="Checks by signal" class="nw-checks">
          <DataTable bare>
            <thead>
              <tr><th class="nw-signal-col">Signal</th><th>Check</th><th class="nw-group-col">Groups evaluated</th><th class="nw-sparse-col">Insufficient data</th></tr>
            </thead>
            <tbody v-for="group in groups" :key="group.signal">
              <tr v-for="(check, index) in group.checks" :key="check.id">
                <td v-if="index === 0" :rowspan="group.checks.length" class="nw-group">
                  <strong>
                    <svg width="16" height="16" viewBox="0 0 20 20" stroke="currentColor" stroke-width="1.6" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path v-if="group.signal === 'logs'" d="M3 4h1m3 0h10M3 10h1m3 0h10M3 16h1m3 0h7" />
                      <path v-else-if="group.signal === 'traces'" d="M2 3h9v3H2zM6 9h11v3H6zM9 15h5v3H9z" />
                      <path v-else d="M2 15l5-7 4 4 7-9M2 18h16" />
                    </svg>
                    {{ signalLabel(group.signal) }}
                  </strong>
                  <span>{{ group.sampled === null ? 'Unavailable' : group.sampled.toLocaleString() + ' sampled' }}</span>
                </td>
                <td class="nw-check" :aria-label="check.title">
                  <details>
                    <summary>{{ check.title }}<span v-if="check.findings"> · {{ check.findings }} {{ check.findings === 1 ? 'recommendation' : 'recommendations' }}</span></summary>
                    <p>{{ check.threshold }}</p>
                  </details>
                </td>
                <td>
                  <div v-if="check.evaluated" class="report-meter">
                    <span class="report-track" aria-hidden="true"><span :style="{ width: check.evaluated / check.total * 100 + '%' }"></span></span>
                    <span class="report-number">{{ check.evaluated.toLocaleString() }} <span>/ {{ check.total.toLocaleString() }}</span><span class="nw-mobile"> evaluated</span></span>
                  </div>
                  <span v-else>Not evaluated</span>
                </td>
                <td class="nw-sparse">
                  <template v-if="check.insufficient">
                    {{ check.insufficient.toLocaleString() }}
                    <span v-if="group.signal === 'metrics'">{{ check.insufficient === 1 ? 'group' : 'groups' }}</span>
                    <span v-else>{{ check.insufficient === 1 ? 'service' : 'services' }}</span>
                    <span class="nw-mobile"> skipped</span>
                  </template>
                  <template v-else>—</template>
                </td>
              </tr>
            </tbody>
          </DataTable>
          <p class="report-note">Each check runs per service. Metrics are grouped by source and metric name, with a separate cardinality check per attribute key. Expand a check to see its threshold.</p>
        </section>
      </div>
    </template>
  </div>
</template>

<style scoped src="../styles/views/TelemetryReport.css"></style>
<style scoped src="../styles/views/NoiseWasteView.css"></style>
