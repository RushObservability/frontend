<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useApi } from '../composables/useApi'
import { useTenant } from '../composables/useTenant'
import ReportRefresh from '../components/ReportRefresh.vue'
import DataTable from '../components/DataTable.vue'
import EmptyState from '../components/EmptyState.vue'
import TimePicker from '../components/TimePicker.vue'
import { samplePercentage, serviceLabel, specRuleUrl, type InstrumentationScore, type QualityResponse, type QualityFinding, type QualityRule, type QualityScore } from '../lib/telemetryQuality'

const api = useApi()
const route = useRoute()
const router = useRouter()
const { activeTenantName } = useTenant()
const initialMinutes = Number(route.query.minutes)
const minutes = ref(Number.isInteger(initialMinutes) && initialMinutes >= 5 && initialMinutes <= 10080 ? initialMinutes : 1440)
const presets = [{ label: '1h', value: 60 }, { label: '6h', value: 360 }, { label: '24h', value: 1440 }, { label: '7d', value: 10080 }]
const tabs = ['findings', 'services', 'history', 'coverage'] as const
type Tab = typeof tabs[number]
const tab = ref<Tab>(tabs.includes(route.query.view as Tab) ? route.query.view as Tab : 'findings')
const service = ref(typeof route.query.service === 'string' ? `service:${route.query.service}` : '*')
const selectedId = ref(typeof route.query.finding === 'string' ? route.query.finding : '')
const report = ref<QualityResponse | null>(null)
const loading = ref(false)
const error = ref('')
const showVersions = ref(false)
const servicePage = ref(0)
const historyStatus = ref('all')
const historyId = ref('')
const historyPage = ref(0)
let generation = 0
let controller: AbortController | undefined
let disposed = false

const ruleMap = computed(() => new Map(report.value?.rules.map(rule => [rule.id, rule]) ?? []))
const serviceOptions = computed(() => Array.from(new Set([
  ...report.value?.services.map(s => s.service) ?? [],
  ...report.value?.findings.map(f => f.service) ?? [],
  ...report.value?.history?.map(h => h.service) ?? [],
])).sort())
function validImpact(value: unknown) { return typeof value === 'string' && ['high', 'medium', 'low'].includes(value) ? value : '*' }
const impact = ref(validImpact(route.query.impact))
const filteredFindings = computed(() => report.value?.findings.filter(f =>
  (service.value === '*' || `service:${f.service}` === service.value) && (impact.value === '*' || ruleFor(f)?.impact === impact.value)
) ?? [])
const selected = computed(() => filteredFindings.value.find(f => f.id === selectedId.value) ?? filteredFindings.value[0])
const pageSize = 20
const page = computed(() => Math.max(0, Math.floor(filteredFindings.value.findIndex(f => f.id === selectedId.value) / pageSize)))
const pageFindings = computed(() => filteredFindings.value.slice(page.value * pageSize, (page.value + 1) * pageSize))
const history = computed(() => report.value?.history ?? [])
const findingHistory = computed(() => history.value.find(h => h.id === selected.value?.id))
const filteredHistory = computed(() => history.value.filter(h => (service.value === '*' || `service:${h.service}` === service.value) && (historyStatus.value === 'all' || historyStatus.value === h.status)))
const visibleHistory = computed(() => filteredHistory.value.slice(historyPage.value * 25, (historyPage.value + 1) * 25))
const historyPages = computed(() => Math.max(1, Math.ceil(filteredHistory.value.length / 25)))
const selectedRule = computed(() => selected.value ? ruleMap.value.get(selected.value.rule_id) : undefined)
const assessed = computed(() => (report.value?.assessed_services ?? 0) > 0)
const unavailable = computed(() => report.value?.sources.filter(s => s.status === 'unavailable') ?? [])
const sampleCount = computed(() => report.value?.sources.reduce((sum, s) => sum + s.sampled_records, 0) ?? 0)
const visibleServices = computed(() => report.value?.services.slice(servicePage.value * 25, (servicePage.value + 1) * 25) ?? [])
const servicePages = computed(() => Math.max(1, Math.ceil((report.value?.services.length ?? 0) / 25)))
const ruleRows = computed(() => report.value?.rules.map(rule => {
  const checks = report.value!.services.flatMap(s => s.checks.filter(c => c.rule_id === rule.id))
  return { ...rule, evaluated: checks.filter(c => c.status !== 'not_evaluated').length, findings: checks.filter(c => c.status === 'finding').length }
}) ?? [])

const standardRules = computed(() => report.value?.standard_rules ?? [])
const implementedRules = computed(() => standardRules.value.filter(rule => rule.implemented).length)
const standardRows = computed(() => standardRules.value.map(rule => {
  const checks = report.value!.services.flatMap(s => s.standard?.filter(c => c.rule_id === rule.id) ?? [])
  return { ...rule, evaluated: checks.filter(c => c.status !== 'not_evaluated').length, findings: checks.filter(c => c.status === 'finding').length }
}))

function date(value: string): string {
  const parsed = new Date(value)
  return Number.isFinite(parsed.getTime()) ? parsed.toLocaleString() : 'Not available'
}
function scoreLabel(value?: QualityScore): string { return value?.value == null ? 'Not evaluated' : `${value.value} / 100` }
function standardLabel(value?: InstrumentationScore): string { return value?.value == null ? 'Not evaluated' : `${value.value} · ${value.category}` }
function changeLabel(kind: string): string { return ({ opened: 'First detected', resolved: 'Resolved', reopened: 'Reopened', versions_changed: 'Affected versions changed' } as Record<string, string>)[kind] ?? kind }
function impactLabel(value: unknown): string { return value === 'high' ? 'High' : value === 'medium' ? 'Medium' : 'Low' }
function ruleFor(finding: QualityFinding): QualityRule | undefined { return ruleMap.value.get(finding.rule_id) }
function checkCount(row: QualityResponse['services'][number]): string {
  const evaluated = row.checks.filter(c => c.status !== 'not_evaluated')
  return evaluated.length ? `${evaluated.filter(c => c.status === 'pass').length} / ${evaluated.length}` : 'Not evaluated'
}
function sourceLabel(table: unknown): string {
  return ({ spans: 'Traces', logs: 'Logs', metrics_gauge: 'Gauge metrics', metrics_sum: 'Sum metrics', metrics_histogram: 'Histogram metrics', metrics_exp_histogram: 'Exponential histogram metrics', metrics_summary: 'Summary metrics' } as Record<string, string>)[String(table)] || String(table)
}
function syncUrl() {
  void router.replace({ query: { ...route.query, minutes: String(minutes.value), view: tab.value === 'findings' ? undefined : tab.value, service: service.value === '*' ? undefined : service.value.slice(8), impact: impact.value === '*' ? undefined : impact.value, finding: selectedId.value || undefined } })
}
function selectFinding(finding: QualityFinding) {
  selectedId.value = finding.id
  showVersions.value = false
  syncUrl()
  focusDetail('tq-finding-detail')
}
function focusDetail(id: string) {
  void nextTick(() => {
    const detail = document.getElementById(id)
    if (!detail?.querySelector<HTMLElement>('.report-back')?.offsetWidth) return
    detail.focus({ preventScroll: true })
    detail.scrollIntoView({ block: 'start' })
  })
}
function selectHistory(id: string) {
  if (historyId.value === id) { historyId.value = ''; return }
  historyId.value = id
  focusDetail('tq-history-detail')
}
function backToList(id: string) {
  const selected = document.getElementById(id)?.querySelector<HTMLElement>('[aria-pressed="true"]')
  selected?.focus({ preventScroll: true })
  selected?.scrollIntoView({ block: 'center' })
}
function showService(name: string) {
  impact.value = '*'
  service.value = `service:${name}`
  selectTab('findings')
}
function changePage(next: number) {
  selectedId.value = filteredFindings.value[next * pageSize]?.id ?? ''
  showVersions.value = false
  syncUrl()
  void nextTick(() => {
    const first = document.querySelector<HTMLElement>('#tq-findings-list .tq-finding')
    first?.focus({ preventScroll: true })
    document.getElementById('tq-findings-list')?.scrollIntoView({ block: 'start' })
  })
}
function selectTab(value: Tab) { tab.value = value; syncUrl() }
function tabKey(event: KeyboardEvent, index: number) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
  selectTab(tabs[next]!)
  document.getElementById(`tq-tab-${tabs[next]}`)?.focus()
}

async function load() {
  const request = ++generation
  controller?.abort()
  controller = new AbortController()
  const ownController = controller
  loading.value = true
  report.value = null
  error.value = ''
  showVersions.value = false
  servicePage.value = 0
  historyPage.value = 0
  historyId.value = ''
  try {
    const response = await api.getTelemetryQuality(minutes.value, ownController.signal)
    if (disposed || request !== generation || ownController.signal.aborted) return
    report.value = response
    if (service.value !== '*' && !serviceOptions.value.some(s => `service:${s}` === service.value)) service.value = '*'
    if (!filteredFindings.value.some(f => f.id === selectedId.value)) selectedId.value = filteredFindings.value[0]?.id ?? ''
    syncUrl()
  } catch (cause: unknown) {
    if (disposed || request !== generation || ownController.signal.aborted) return
    if (!(cause instanceof Error && cause.name === 'AbortError')) error.value = cause instanceof Error ? cause.message : 'Unable to evaluate telemetry quality.'
  } finally {
    if (!disposed && request === generation) loading.value = false
  }
}
watch([minutes, activeTenantName], () => { void load() }, { immediate: true })
watch(minutes, syncUrl)
watch([service, historyStatus], () => { historyPage.value = 0; historyId.value = '' })
watch([service, impact], () => {
  if (!filteredFindings.value.some(f => f.id === selectedId.value)) selectedId.value = filteredFindings.value[0]?.id ?? ''
  showVersions.value = false
  syncUrl()
})
watch(() => route.query, query => {
  const value = Number(query.minutes ?? 1440)
  if (Number.isInteger(value) && value >= 5 && value <= 10080 && value !== minutes.value) minutes.value = value
  tab.value = tabs.includes(query.view as Tab) ? query.view as Tab : 'findings'
  impact.value = validImpact(query.impact)
  service.value = typeof query.service === 'string' ? `service:${query.service}` : '*'
  selectedId.value = typeof query.finding === 'string' ? query.finding : ''
})
onBeforeUnmount(() => { disposed = true; generation++; controller?.abort() })
</script>

<template>
  <div class="report-page telemetry-quality-view">
    <header class="report-header">
      <h1>Telemetry quality</h1>
      <div class="report-controls">
        <TimePicker v-model="minutes" :presets="presets" />
        <ReportRefresh :disabled="loading" @click="load" />
      </div>
      <p v-if="report" class="report-summary">
        {{ sampleCount.toLocaleString() }} sampled records across {{ report.assessed_services }} {{ report.assessed_services === 1 ? 'service' : 'services' }}
        <span class="report-time" :title="date(report.evaluated_at)">Updated {{ new Date(report.evaluated_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) }}</span>
      </p>
    </header>
    <EmptyState v-if="error" tone="error" icon="!" title="Quality analysis unavailable" :description="error" compact>
      <template #action><button class="report-button" @click="load">Try again</button></template>
    </EmptyState>
    <EmptyState v-if="loading" tone="loading" title="Checking telemetry quality…" compact />
    <template v-if="report">
      <div v-if="report.partial" class="report-notice" role="status">
        <strong>Analysis incomplete</strong>
        <p v-if="unavailable.length">Couldn’t evaluate {{ unavailable.map(s => sourceLabel(s.table)).join(', ') }}.</p>
        <p v-if="!report.inventory_available">The linked-service inventory could not be loaded. Services without sampled data may be missing from this list.</p>
        <p v-if="report.inventory_capped">The linked-service inventory is capped. Additional linked services may not appear in this assessment.</p>
        <p v-if="report.omitted_findings || report.omitted_services">{{ report.omitted_findings }} findings and {{ report.omitted_services }} services are outside the response limit.</p>
      </div>
      <div class="report-panel">
        <div class="report-bar">
          <nav class="report-tabs" role="tablist" aria-label="Telemetry quality views">
            <button v-for="(value, index) in tabs" :id="'tq-tab-' + value" :key="value" role="tab"
              :aria-controls="'tq-panel-' + value" :aria-selected="tab === value" :tabindex="tab === value ? 0 : -1"
              @click="selectTab(value)" @keydown="tabKey($event, index)">
              {{ value === 'coverage' ? 'Rule coverage' : value === 'services' ? 'Services' : value === 'history' ? 'History' : 'Findings' }}
              <span v-if="value === 'findings'" class="report-count">{{ assessed ? report.finding_count : '—' }}</span>
            </button>
          </nav>
          <RouterLink class="report-link" :to="{ name: 'noise-waste', query: { minutes: String(minutes) } }">Noise &amp; waste <span aria-hidden="true">→</span></RouterLink>
        </div>
        <div class="tq-summary">
          <div class="tq-stat">
            <span>Rush sample score</span>
            <strong>{{ report.score?.value ?? '—' }}<small v-if="report.score?.value != null"> / 100</small></strong>
            <p>{{ report.score?.evaluated_checks ?? 0 }} checks evaluated · {{ report.score?.not_evaluated_checks ?? 0 }} not evaluated</p>
          </div>
          <div v-if="standardRules.length" class="tq-stat">
            <span>Instrumentation Score</span>
            <strong>{{ report.instrumentation_score?.value ?? '—' }}<small v-if="report.instrumentation_score?.value != null"> / 100</small></strong>
            <p><template v-if="report.instrumentation_score?.category">{{ report.instrumentation_score.category }} · </template><template v-if="implementedRules < standardRules.length">Incomplete: </template>{{ implementedRules }} of {{ standardRules.length }} spec rules implemented · <button class="report-action" @click="selectTab('coverage')">See rules</button></p>
          </div>
          <div class="tq-stat">
            <span>Services assessed</span>
            <strong>{{ report.assessed_services }}<small> / {{ report.assessed_services + report.unknown_services }}</small></strong>
            <p>{{ report.unknown_services }} without sampled data</p>
          </div>
        </div>

        <section v-show="tab === 'findings'" id="tq-panel-findings" role="tabpanel" aria-labelledby="tq-tab-findings">
          <div v-if="report.findings.length" class="report-filters">
            <select v-model="service" aria-label="Filter findings by service">
              <option value="*">All services</option>
              <option v-for="name in serviceOptions" :key="name" :value="'service:' + name">{{ serviceLabel(name) }}</option>
            </select>
            <select v-model="impact" aria-label="Filter findings by impact">
              <option value="*">All impacts</option>
              <option value="high">High impact</option><option value="medium">Medium impact</option><option value="low">Low impact</option>
            </select>
            <span v-if="service === '*' && impact === '*'" class="tq-high-count">{{ report.high_impact_findings }} high impact</span>
            <span class="report-range" role="status" v-if="filteredFindings.length">{{ page * pageSize + 1 }}–{{ page * pageSize + pageFindings.length }} of {{ filteredFindings.length }}</span>
          </div>
          <div v-if="filteredFindings.length" class="report-layout">
            <div id="tq-findings-list" class="report-list">
              <DataTable bare>
                <thead><tr><th>Finding</th><th class="tq-impact-col">Impact</th><th class="report-share">Affected</th></tr></thead>
                <tbody>
                  <tr v-for="finding in pageFindings" :key="finding.id" class="report-row" :class="{ 'is-selected': selected?.id === finding.id }" @click="selectFinding(finding)">
                    <td>
                      <button class="tq-finding" :aria-pressed="selected?.id === finding.id">
                        <strong>{{ ruleFor(finding)?.title ?? finding.rule_id }}</strong>
                        <span class="tq-service" :title="serviceLabel(finding.service)">{{ serviceLabel(finding.service) }}</span>
                        <span v-if="finding.subject" class="report-subject" :title="finding.subject">{{ finding.subject }}</span>
                      </button>
                    </td>
                    <td><span class="tq-impact" :class="ruleFor(finding)?.impact">{{ impactLabel(ruleFor(finding)?.impact) }}</span></td>
                    <td>
                      <div v-if="finding.sampled" class="report-meter">
                        <span aria-hidden="true" class="report-track"><span :style="{ width: 100 * finding.affected / finding.sampled + '%' }"></span></span>
                        <span class="report-number">{{ samplePercentage(finding.affected, finding.sampled) }}</span>
                      </div>
                      <span v-else>Not evaluated</span>
                    </td>
                  </tr>
                </tbody>
              </DataTable>
              <div v-if="filteredFindings.length > pageSize" class="report-pagination">
                <button class="report-button" :disabled="!page" @click="changePage(page - 1)">Previous</button>
                <span>{{ page + 1 }} / {{ Math.ceil(filteredFindings.length / pageSize) }}</span>
                <button class="report-button" :disabled="(page + 1) * pageSize >= filteredFindings.length" @click="changePage(page + 1)">Next</button>
              </div>
            </div>
            <section v-if="selected && selectedRule" id="tq-finding-detail" class="report-detail" tabindex="-1" aria-label="Selected finding" aria-live="polite">
              <button class="report-back" @click="backToList('tq-findings-list')">Back to findings</button>
              <p class="report-detail-service tq-detail-service">{{ serviceLabel(selected.service) }} <span>· {{ selectedRule.signals }}</span></p>
              <h2>{{ selectedRule.title }}</h2>
              <p v-if="selected.subject" class="mono">{{ selected.subject }}</p>
              <div class="report-impact">
                <strong v-if="selected.sampled">{{ samplePercentage(selected.affected, selected.sampled) }}</strong>
                <span>{{ selected.affected.toLocaleString() }} / {{ selected.sampled.toLocaleString() }} records affected</span>
              </div>
              <h3>Observed</h3><p>{{ selected.observed }}</p>
              <h3>Expected</h3><p>{{ selected.expected }}</p>
              <h3>Recommended fix</h3><p>{{ selectedRule.remediation }}</p>
              <dl v-if="findingHistory" class="tq-tracked">
                <dt>Tracked since</dt><dd>{{ date(findingHistory.first_detected) }}</dd>
                <dt>Last detected</dt><dd>{{ date(findingHistory.last_detected) }}</dd>
                <dt>Occurrences</dt><dd>{{ findingHistory.occurrences }}</dd>
              </dl>
              <details :key="selected.id">
                <summary>Check details &amp; sample window</summary>
                <p>{{ selectedRule.description }}</p>
                <dl><dt>Rule</dt><dd>{{ selectedRule.id }}</dd><dt>First observed</dt><dd>{{ date(selected.first_observed) }}</dd><dt>Last observed</dt><dd>{{ date(selected.last_observed) }}</dd></dl>
                <p v-if="findingHistory">Scheduled 24h scans track this finding independently of the selected sample.</p>
              </details>
              <div class="tq-actions">
                <button class="report-button" :aria-expanded="showVersions" aria-controls="tq-version-evidence" @click="showVersions = !showVersions">{{ showVersions ? 'Hide' : 'Inspect' }} version evidence</button>
                <RouterLink v-if="selected.service" class="report-action" :to="{ name: 'service-detail', params: { serviceName: selected.service }, query: { t: String(minutes) } }">Open service <span aria-hidden="true">→</span></RouterLink>
              </div>
              <section v-if="showVersions" id="tq-version-evidence">
                <h3>Observed versions</h3>
                <p>Up to 20 sampled versions. A version change alone cannot establish a cause.</p>
                <DataTable bare>
                  <thead><tr><th>Version</th><th>Affected / sampled</th></tr></thead>
                  <tbody><tr v-for="version in selected.versions" :key="version.version"><td>{{ version.version || 'Not recorded' }}</td><td>{{ version.affected.toLocaleString() }} / {{ version.sampled.toLocaleString() }}</td></tr></tbody>
                </DataTable>
                <p v-if="!selected.versions.length">No versions were recorded in this sample.</p>
              </section>
            </section>
          </div>
          <EmptyState v-else-if="report.findings.length" title="No findings match these filters" compact>
            <template #action><button class="report-button" @click="service = '*'; impact = '*'">Clear filters</button></template>
          </EmptyState>
          <EmptyState v-else :title="assessed ? 'No findings in this sample' : 'No telemetry assessed'"
            :description="assessed ? 'Only checks with enough data count toward the score.' : 'Try a wider time range or review source coverage.'" compact />
        </section>

        <section v-show="tab === 'services'" id="tq-panel-services" role="tabpanel" aria-labelledby="tq-tab-services">
          <div class="report-intro">
            <h2>Service coverage</h2>
            <p>Passing counts exclude checks with insufficient data. Select a finding count to inspect that service.</p>
          </div>
          <DataTable v-if="visibleServices.length" class="tq-services" bare>
            <thead><tr><th>Service</th><th>Checks passing</th><th>Sample score</th><th v-if="standardRules.length">Instrumentation Score</th><th class="num">Sampled</th><th class="num">Findings</th></tr></thead>
            <tbody>
              <tr v-for="row in visibleServices" :key="row.service">
                <td><strong>{{ serviceLabel(row.service) }}</strong><p>{{ row.status === 'unknown' ? 'Unknown · no sampled data' : row.status === 'findings' ? 'Findings in sample' : 'No findings in sample' }}</p></td>
                <td data-label="Checks passing">{{ checkCount(row) }}</td>
                <td data-label="Sample score">{{ scoreLabel(row.score) }}</td>
                <td v-if="standardRules.length" data-label="Instrumentation Score">{{ standardLabel(row.instrumentation_score) }}</td>
                <td class="num" data-label="Sampled">{{ row.sampled_records.toLocaleString() }}</td>
                <td class="num" data-label="Findings">
                  <button v-if="row.finding_count && report.findings.some(f => f.service === row.service)" class="report-action" :aria-label="'View findings for ' + serviceLabel(row.service)" @click="showService(row.service)">{{ row.finding_count }} →</button>
                  <template v-else>{{ row.status === 'unknown' ? '—' : row.finding_count }}</template>
                </td>
              </tr>
            </tbody>
          </DataTable>
          <EmptyState v-else title="No services found in this window" compact />
          <div v-if="servicePages > 1" class="report-pagination">
            <button class="report-button" :disabled="!servicePage" @click="servicePage--">Previous</button>
            <span>Page {{ servicePage + 1 }} of {{ servicePages }}</span>
            <button class="report-button" :disabled="servicePage + 1 >= servicePages" @click="servicePage++">Next</button>
          </div>
        </section>

        <section v-show="tab === 'history'" id="tq-panel-history" role="tabpanel" aria-labelledby="tq-tab-history">
          <EmptyState v-if="!report.history_available" title="Finding history unavailable" description="Current findings are still available." compact />
          <template v-else>
            <div class="report-filters">
              <select v-model="service" aria-label="Filter history by service">
                <option value="*">All services</option>
                <option v-for="name in serviceOptions" :key="name" :value="'service:' + name">{{ serviceLabel(name) }}</option>
              </select>
              <select v-model="historyStatus" aria-label="Filter history by status">
                <option value="all">All statuses</option><option value="open">Open</option><option value="resolved">Resolved</option>
              </select>
              <span class="report-range">90 days of scheduled scans</span>
            </div>
            <p v-if="report.history_capped" class="report-note" role="status">Showing the 500 most recently updated findings.</p>
            <DataTable v-if="visibleHistory.length" id="tq-history-list" class="tq-history" bare>
              <thead><tr><th>Finding</th><th>Status</th><th>First detected</th><th>Last detected</th><th class="num">Occurrences</th></tr></thead>
              <tbody>
                <template v-for="row in visibleHistory" :key="row.id">
                  <tr class="tq-history-row" @click="selectHistory(row.id)">
                    <td><button class="report-action" :aria-pressed="historyId === row.id">{{ ruleMap.get(row.rule_id)?.title ?? row.rule_id }}</button><p>{{ serviceLabel(row.service) }}</p></td>
                    <td data-label="Status">{{ row.status === 'resolved' ? 'Resolved' : 'Open' }}</td>
                    <td data-label="First detected">{{ date(row.first_detected) }}</td>
                    <td data-label="Last detected">{{ date(row.last_detected) }}</td>
                    <td class="num" data-label="Occurrences">{{ row.occurrences }}</td>
                  </tr>
                  <tr v-if="historyId === row.id">
                    <td colspan="5">
                      <section id="tq-history-detail" tabindex="-1" aria-label="Finding timeline">
                        <button class="report-back" @click="backToList('tq-history-list')">Back to history</button>
                        <h3>Last saved evidence</h3><p>{{ row.latest.observed }}</p>
                        <ol>
                          <li v-for="(change, index) in row.changes" :key="index">
                            <time :datetime="change.at">{{ date(change.at) }}</time>
                            <strong>{{ changeLabel(change.kind) }}</strong>
                            <span v-if="change.versions.length">Affected versions: {{ change.versions.join(', ') }}</span>
                          </li>
                        </ol>
                      </section>
                    </td>
                  </tr>
                </template>
              </tbody>
            </DataTable>
            <EmptyState v-else title="No saved findings match these filters" compact />
            <div v-if="historyPages > 1" class="report-pagination">
              <button class="report-button" :disabled="!historyPage" @click="historyPage--">Previous</button>
              <span>Page {{ historyPage + 1 }} of {{ historyPages }}</span>
              <button class="report-button" :disabled="historyPage + 1 >= historyPages" @click="historyPage++">Next</button>
            </div>
            <details class="report-method">
              <summary>How history works</summary>
              <p>Scheduled scans cover the previous 24 hours and retain up to 20 changes per finding for 90 days. A passing check in a complete, uncapped scan resolves a finding. Missing data keeps it open. Version changes alone cannot establish a cause.</p>
              <p>Last scheduled scan · {{ report.scheduled_at ? date(report.scheduled_at) : 'Not available yet' }}. Scans run every five minutes for up to 20 tenants per cycle.</p>
            </details>
          </template>
        </section>

        <section v-show="tab === 'coverage'" id="tq-panel-coverage" role="tabpanel" aria-labelledby="tq-tab-coverage">
          <div class="report-intro">
            <h2>Rush checks</h2>
            <p>Rush sample score v1 is the percentage of evaluated weight that passed, rounded to the nearest integer. High impact counts 3, medium 2 and low 1. Each service and rule pair counts once. Insufficient data carries no weight.</p>
          </div>
          <DataTable bare class="tq-rules" :rows="ruleRows" row-key="id" :columns="[
            { key: 'title', label: 'Check' }, { key: 'signals', label: 'Signals' },
            { key: 'evaluated', label: 'Services evaluated', align: 'right' },
            { key: 'findings', label: 'Services with findings', align: 'right' },
          ]">
            <template #cell-title="{ row }">
              <strong>{{ row.title }}</strong><p class="tq-rule-description">{{ row.description }}</p>
            </template>
          </DataTable>
          <template v-if="standardRules.length">
            <h2 class="tq-sources-title">Instrumentation Score rules</h2>
            <p class="tq-section-note">The <a href="https://github.com/instrumentation-score/spec" target="_blank" rel="noopener noreferrer">Instrumentation Score</a> uses a weighted pass rate. Critical counts 40, Important 30, Normal 20 and Low 10. Rush implements {{ implementedRules }} of {{ standardRules.length }} rules from {{ report.standard_spec }}. This partial score averages service scores over your selected sample instead of the standard 30 days.</p>
            <DataTable bare class="tq-rules" :rows="standardRows" row-key="id" :columns="[
              { key: 'id', label: 'Rule' }, { key: 'impact', label: 'Impact' },
              { key: 'evaluated', label: 'Services evaluated', align: 'right' },
              { key: 'findings', label: 'Services failing', align: 'right' },
            ]">
              <template #cell-id="{ row }"><a class="tq-rule-title" :href="specRuleUrl(String(row.id))" target="_blank" rel="noopener noreferrer"><code>{{ row.id }}</code></a><p class="tq-rule-description">{{ row.description }}<template v-if="!row.implemented"> Not implemented: {{ row.note }}</template></p></template>
              <template #cell-impact="{ row }">{{ row.impact }} · {{ row.weight }}</template>
              <template #cell-evaluated="{ row }">{{ row.implemented ? row.evaluated : '—' }}</template>
              <template #cell-findings="{ row }">{{ row.implemented ? row.findings : '—' }}</template>
            </DataTable>
          </template>
          <h2 class="tq-sources-title">Source coverage</h2>
          <DataTable bare class="report-sources" :rows="report.sources" row-key="table" :columns="[
            { key: 'table', label: 'Source' }, { key: 'status', label: 'Status' },
            { key: 'sampled_records', label: 'Sampled', align: 'right' },
            { key: 'capped', label: 'Cap reached', align: 'right' },
          ]">
            <template #cell-table="{ value }">{{ sourceLabel(value) }}</template>
            <template #cell-status="{ value }">{{ value === 'available' ? 'Available' : 'Not evaluated · unavailable' }}</template>
            <template #cell-sampled_records="{ row, value }">{{ row.status === 'available' ? Number(value).toLocaleString() : '—' }}</template>
            <template #cell-capped="{ row, value }">{{ row.status === 'available' ? (value ? 'Yes' : 'No') : '—' }}</template>
          </DataTable>
          <details class="report-method">
            <summary>How sampling works</summary>
            <p>{{ report.sampling }}</p>
            <p>Up to {{ report.sample_limit_per_source.toLocaleString() }} records per source from {{ date(report.from) }} to {{ date(report.to) }}. {{ report.cache_hit ? 'Cached assessment.' : '' }}</p>
          </details>
        </section>
      </div>
    </template>
  </div>
</template>

<style scoped src="../styles/views/TelemetryReport.css"></style>
<style scoped src="../styles/views/TelemetryQualityView.css"></style>
