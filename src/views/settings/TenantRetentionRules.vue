<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import ExploreSearchBox from '../../components/ExploreSearchBox.vue'
import { formatRetentionSearch, parseRetentionSearch, retentionField, retentionFields, retentionOperators, type Signal } from '../../lib/retentionSearch'
import { searchParts } from '../../lib/logAutocomplete'
import { useApi } from '../../composables/useApi'
import type { RetentionMatch, TenantRetentionRules } from '../../types'

const props = defineProps<{ tenantId: string }>()
const emit = defineEmits<{ close: [], saved: [], dirty: [value: boolean] }>()
const api = useApi()
const policy = ref<TenantRetentionRules>()
const modes = { default: 'Default', keep: 'Keep', drop: 'Drop' }
type Mode = keyof typeof modes | 'mixed'
type Draft = {
  signal: Signal
  mode: Mode
  original: Mode
  keep: string[]
  after: number
  allAges: boolean
  drop: { query: string; days: number }[]
}
const drafts = ref<Draft[]>([])
const error = ref('')
const saving = ref(false)
type Payload = Pick<TenantRetentionRules, 'rules' | 'keep_only'>
const reviewing = ref<Payload>()
const body = ref<HTMLElement>()
const signals = { logs: 'Logs', traces: 'APM', metrics: 'Metrics' }
const ruleAge = (days: number) => days === 1 ? '24 hours' : `${days} days`
const confirmed = ref(false)
const allAges = computed(() => reviewing.value?.keep_only.some(k => k.delete_others_after_days === 0))
const active = computed(() => drafts.value.filter(d => d.mode === 'keep' || d.mode === 'drop'))
const conditionCount = computed(() => active.value.flatMap(d => d.mode === 'keep' ? d.keep : d.drop.map(r => r.query))
  .reduce((n, query) => n + Math.max(1, searchParts(query, true).length), 0))
// Preserve drafts when switching modes. Only the selected mode is reviewed and saved.
const snapshot = computed(() => JSON.stringify(drafts.value.map(d => [
  d.mode, d.mode === 'keep' ? [d.keep, d.allAges ? 0 : d.after] : d.mode === 'drop' ? d.drop : null,
])))
const original = ref('')
const dirty = computed(() => !!policy.value && snapshot.value !== original.value)
const unresolved = computed(() => drafts.value.some(d => d.mode === 'mixed'))
const replacements = computed(() => drafts.value.filter(d => d.original !== 'default' && d.original !== d.mode))
watch(dirty, value => emit('dirty', value))

const keys = ref<Partial<Record<Signal, string[]>>>({})
const lookupError = ref(false)
const cache = new Map<string, Promise<string[]>>()
function lookup(signal: Signal, target?: { field: string } | { key: string }) {
  const id = JSON.stringify([props.tenantId, signal, target])
  if (!cache.has(id)) {
    cache.set(id, api.getTenantRetentionMetadata(props.tenantId, signal, target).catch(() => {
      lookupError.value = true
      cache.delete(id)
      return []
    }))
  }
  return cache.get(id)!
}
watch(active, selected => {
  for (const { signal } of selected) {
    if (signal !== 'metrics' && !keys.value[signal]) {
      lookup(signal).then(result => { keys.value[signal] = result })
    }
  }
})
const fields = computed(() => ({
  logs: retentionFields('logs', keys.value.logs ?? []),
  traces: retentionFields('traces', keys.value.traces ?? []),
  metrics: retentionFields('metrics', []),
}))
function searchProps(signal: Signal, keep: boolean) {
  return {
    scope: props.tenantId + '/' + signal, fields: fields.value[signal], wrap: true, offerFields: true, extended: true,
    placeholder: signal === 'metrics' ? 'metric_name=~"^node_.*"' : keep ? 'service_name=payments' : 'service_name=gateway url~"/health"',
    operators: (name: string) => retentionOperators(signal, name, keep),
    suggestValues: async (name: string, prefix: string) => {
      const target = retentionField(signal, name)
      if (!target || signal === 'metrics' || name === 'body' || name === 'url') return []
      if (name === 'service_name') {
        try {
          return await api.getTenantRetentionMetadata(props.tenantId, signal, { field: name, prefix })
        } catch {
          lookupError.value = true
          return []
        }
      }
      const values = await lookup(signal, target.field === 'metadata' ? { key: target.key! } : { field: target.key ?? name })
      return values.filter(v => v.toLowerCase().startsWith(prefix.toLowerCase()))
    },
  }
}
function unsampled(signal: Signal, match: RetentionMatch) {
  return [match, ...match.and ?? []].some(t => t.field === 'metadata' && !keys.value[signal]?.includes(t.key!))
}

function newDrop(limit: number) {
  return { query: '', days: Math.min(28, limit) }
}

async function load() {
  error.value = ''
  try {
    const result = await api.getTenantRetentionRules(props.tenantId)
    policy.value = result
    drafts.value = (Object.keys(signals) as Signal[]).map(signal => {
      const limit = result.limits[signal]
      const list = result.keep_only?.find(k => k.signal === signal)
      const rules = result.rules.filter(r => r.signal === signal)
      const mode: Mode = list ? (rules.length ? 'mixed' : 'keep') : (rules.length ? 'drop' : 'default')
      return {
        signal, mode, original: mode,
        keep: list?.matches.map(formatRetentionSearch) ?? [''],
        after: list?.delete_others_after_days || Math.max(1, Math.min(90, limit - 1)),
        allAges: list?.delete_others_after_days === 0,
        drop: rules.length ? rules.map(r => ({ query: formatRetentionSearch(r), days: r.retain_days })) : [newDrop(limit)],
      }
    })
    original.value = snapshot.value
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Could not load retention rules.'
  }
}
onMounted(load)

async function review(value: boolean) {
  confirmed.value = false
  error.value = ''
  reviewing.value = undefined
  if (value) {
    let context = ''
    try {
      if (conditionCount.value > 32) throw new Error('A tenant can have at most 32 retention conditions.')
      if (unresolved.value) throw new Error('Choose one mode for each signal before reviewing.')
      const next: Payload = { rules: [], keep_only: [] }
      for (const d of active.value) {
        if (d.mode === 'keep') {
          next.keep_only.push({
            signal: d.signal,
            delete_others_after_days: d.allAges ? 0 : d.after,
            matches: d.keep.map((query, i) => {
              context = `Keep · ${signals[d.signal]} · Search ${i + 1}. `
              return parseRetentionSearch(d.signal, query, true)
            }),
          })
        } else {
          d.drop.forEach(({ query, days }, i) => {
            context = `Drop · ${signals[d.signal]} · Search ${i + 1}. `
            next.rules.push({ signal: d.signal, retain_days: days, ...parseRetentionSearch(d.signal, query) })
          })
        }
      }
      reviewing.value = next
    } catch (e) {
      error.value = context + (e instanceof Error ? e.message : 'Check your search.')
    }
  }
  await nextTick()
  body.value?.scrollTo(0, 0)
}

async function save() {
  if (!reviewing.value || saving.value || (allAges.value && !confirmed.value)) return
  saving.value = true
  try {
    await api.setTenantRetentionRules(props.tenantId, reviewing.value)
    emit('saved')
    emit('close')
  } catch (e) {
    await review(false)
    error.value = e instanceof Error ? e.message : 'Could not save retention rules.'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <form class="rules" @submit.prevent="review(true)">
    <div ref="body" class="body">
      <p v-if="error" role="alert">{{ error }} <button v-if="!policy" type="button" @click="load">Retry</button></p>
      <p v-else-if="!policy" role="status">Loading retention rules…</p>
      <template v-if="policy">
        <p v-if="!policy.enabled" class="notice">Cleanup is disabled. Saved rules take effect when the retention enforcer starts.</p>
        <p v-else-if="policy.dry_run" class="notice">Dry run is on. Saved rules won’t delete data until dry run is turned off.</p>
        <p v-else class="hint">Each day is 24 hours from the event time. Cleanup checks for expired records hourly by default.</p>
        <template v-if="reviewing">
          <h3>{{ conditionCount ? 'Review retention rules' : 'Remove all rules?' }}</h3>
          <p v-if="conditionCount" class="notice">Cleanup permanently deletes expired records, including data collected before you saved these rules.</p>
          <p v-else>Only the default limits will apply. Previously deleted data can’t be recovered.</p>
          <p v-for="d in replacements" :key="d.signal">
            {{ signals[d.signal] }} · {{ d.mode === 'default' ? 'Remove selective rules and use the default period.' : `Replace existing rules with ${d.mode === 'keep' ? 'Keep' : 'Drop'} rules.` }}
          </p>
          <ol>
            <li v-for="list in reviewing.keep_only" :key="list.signal">
              <strong>{{ signals[list.signal] }} · Keep for {{ policy.limits[list.signal] }} days</strong>
              <div v-for="(match, j) in list.matches" :key="j">
                <b v-if="j">OR </b><code>{{ formatRetentionSearch(match) }}</code>
                <p v-if="unsampled(list.signal, match)" class="notice">Metadata key not seen in the last 24h sample. Check the spelling before deleting unmatched records.</p>
              </div>
              <p class="delete">Delete all other {{ list.signal === 'traces' ? 'APM spans' : signals[list.signal].toLowerCase() }}
                {{ !list.delete_others_after_days ? 'at the next cleanup, regardless of age' : `after ${ruleAge(list.delete_others_after_days)}` }}.</p>
              <p>If no search matches any record, cleanup applies to the entire signal, including records with missing fields.</p>
            </li>
            <li v-for="(rule, i) in reviewing.rules" :key="i">
              <strong>{{ rule.signal === 'traces' ? 'APM spans' : signals[rule.signal] }} · Drop matches after {{ ruleAge(rule.retain_days) }}</strong>
              <div><code>{{ formatRetentionSearch(rule) }}</code></div>
              <p v-if="unsampled(rule.signal, rule)">Metadata key not seen in the last 24h sample. Check the spelling.</p>
              <p v-if="[rule, ...rule.and ?? []].some(t => t.op === 'neq' && t.field === 'metadata')">Metadata exclusions skip missing or empty values and protect matches in either source.</p>
              <p v-if="[rule, ...rule.and ?? []].some(t => t.op === 'neq' && t.field !== 'metadata')">Exclusions on individual fields can include records where the field is empty.</p>
            </li>
          </ol>
          <label v-if="allAges" class="confirm">
            <input v-model="confirmed" type="checkbox" />
            I understand that the next cleanup will permanently delete all unmatched data, even new records, for the signals marked “regardless of age”.
          </label>
        </template>
        <template v-else>
          <p>Choose one mode per signal. <strong>Keep</strong> protects matches for the default period. <strong>Drop</strong> deletes matches sooner.</p>
          <p v-if="lookupError" role="status">Suggestions unavailable. You can still type a search.</p>
          <section v-for="d in drafts" :key="d.signal" role="group" :aria-label="signals[d.signal]">
            <div class="heading">
              <div class="title"><strong>{{ signals[d.signal] }}</strong> <span>{{ policy.limits[d.signal] }}d default</span></div>
              <div class="modes" role="radiogroup" :aria-label="`${signals[d.signal]} retention mode`">
                <label v-for="(label, mode) in modes" :key="mode">
                  <input v-model="d.mode" type="radio" :name="d.signal" :value="mode" />
                  <span>{{ label }}</span>
                </label>
              </div>
            </div>
            <template v-if="d.mode === 'mixed'">
              <p class="notice">This signal has both Keep and Drop rules. Choose which to keep before saving.</p>
              <p v-for="(q, i) in d.keep" :key="i">Keep <code>{{ q }}</code></p>
              <p v-for="(r, i) in d.drop" :key="i">Drop after {{ ruleAge(r.days) }} <code>{{ r.query }}</code></p>
            </template>
            <template v-else-if="d.mode === 'keep'">
              <p>Keep records that match any search below for {{ policy.limits[d.signal] }} days.</p>
              <div v-for="(_, i) in d.keep" :key="i" class="match">
                <div v-if="i" class="or">OR</div>
                <ExploreSearchBox v-model="d.keep[i]!" v-bind="searchProps(d.signal, true)" :label="`Keep ${signals[d.signal]} search ${i + 1}`" />
                <button v-if="d.keep.length > 1" type="button" class="remove" @click="d.keep.splice(i, 1)">Remove search {{ i + 1 }}</button>
              </div>
              <button type="button" class="link" :disabled="conditionCount >= 32" @click="d.keep.push('')">+ Add alternative</button>
              <div class="grid">
                <label>Delete everything else
                  <select v-model="d.allAges">
                    <option :value="false">After a shorter period</option>
                    <option :value="true">At next cleanup · any age</option>
                  </select>
                </label>
                <label v-if="!d.allAges">After (days)
                  <input v-model.number="d.after" required type="number" min="1" :max="Math.min(3650, policy.limits[d.signal])" />
                </label>
              </div>
            </template>
            <template v-else-if="d.mode === 'drop'">
              <p>Drop matches after the specified time. Everything else stays for {{ policy.limits[d.signal] }} days.</p>
              <div v-for="(r, i) in d.drop" :key="i" class="match">
                <div class="grid">
                  <div>
                    <div class="caption">Search {{ i + 1 }}</div>
                    <ExploreSearchBox v-model="r.query" v-bind="searchProps(d.signal, false)" :label="`Drop ${signals[d.signal]} search ${i + 1}`" />
                  </div>
                  <label>After (days)
                    <input v-model.number="r.days" required type="number" min="1" :max="Math.min(3650, policy.limits[d.signal])" />
                  </label>
                </div>
                <p v-if="r.days > policy.limits[d.signal]" role="alert">The {{ signals[d.signal] }} limit is {{ policy.limits[d.signal] }} days.</p>
                <button v-if="d.drop.length > 1" type="button" class="remove" @click="d.drop.splice(i, 1)">Remove search {{ i + 1 }}</button>
              </div>
              <button type="button" class="link" :disabled="conditionCount >= 32" @click="d.drop.push(newDrop(policy.limits[d.signal]))">+ Add drop rule</button>
              <p v-if="d.drop.length > 1" class="hint">If multiple rules match, the shortest period wins.</p>
            </template>
            <p v-if="d.signal === 'traces' && d.mode !== 'default'" class="hint">Rules apply to individual spans. RUM is unaffected.</p>
          </section>
          <template v-if="conditionCount">
            <p class="hint">Separate filters with spaces to match all. Use <code>~</code> for contains and <code>=~</code> for regex.</p>
            <p class="hint">Log and APM suggestions use this tenant’s last 24 hours. Use <code>url</code> for structured URLs and paths or <code>metadata.key</code> for a custom attribute.</p>
          </template>
        </template>
      </template>
    </div>
    <footer>
      <button type="button" :disabled="saving" @click="reviewing ? review(false) : emit('close')">{{ reviewing ? 'Back to rules' : 'Cancel' }}</button>
      <button v-if="!reviewing" class="primary" type="submit" :disabled="!dirty || unresolved">Review changes</button>
      <button v-else type="button" class="primary" :disabled="saving || (allAges && !confirmed)" @click="save">{{ saving ? 'Saving…' : 'Save rules' }}</button>
    </footer>
  </form>
</template>

<style scoped>
.rules { min-height: 0; flex: 1; display: flex; flex-direction: column; font-size: 12px; color: var(--text-primary); }
.body { overflow-y: auto; padding: var(--sp-5); flex: 1; }
p { color: var(--text-secondary); line-height: 1.55; margin: 0; }
.notice, [role="alert"] { padding: 10px 12px; background: var(--bg-raised); border-left: 3px solid var(--warning); margin-bottom: 14px; }
[role="alert"] { color: var(--error); border-color: currentColor; }
code, input { font-family: var(--font-mono); margin: 0; font-variant-ligatures: none; }
h3 { font-size: 14px; margin: 0 0 8px; }
section { margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--border); overflow-wrap: anywhere; }
.heading, .title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.heading { justify-content: space-between; margin-bottom: 8px; }
.title strong { font-size: 13px; }
.title span, .caption { color: var(--text-secondary); font-size: 11px; }
.caption { margin-bottom: 4px; }
.modes { display: flex; padding: 2px; background: var(--bg-raised); border: 1px solid var(--border-default); border-radius: 7px; }
.modes label { position: relative; cursor: pointer; }
.modes input { position: absolute; opacity: 0; width: 100%; height: 100%; cursor: pointer; }
.modes span { border-radius: 4px; padding: 6px 11px; font-weight: 600; }
.modes input:checked + span { background: var(--bg-surface); color: var(--accent); box-shadow: 0 1px 3px #0002; }
.modes input:focus-visible + span { outline: 2px solid var(--accent); }
button { font-weight: 500; }
button:disabled { opacity: .5; cursor: not-allowed; }
.grid { display: grid; grid-template-columns: minmax(0,1fr) 96px; gap: 10px; align-items: start; margin-top: 10px; }
.grid label:only-child { grid-column: 1 / -1; }
.link { color: var(--accent); margin-top: 10px; }
.remove { color: var(--text-secondary); font-size: 11px; margin-top: 6px; }
.remove:hover { color: var(--error); }
.match { margin-top: 10px; }
.or { font-size: 10px; font-weight: 600; color: var(--text-muted); margin-bottom: 6px; }
.delete { font-weight: 600; color: var(--text-primary); margin-top: 4px; }
.rules .confirm { display: flex; align-items: flex-start; gap: 8px; padding: 12px; background: var(--bg-raised); color: var(--text-primary); line-height: 1.5; font-size: 12px; }
.confirm input { flex: 0 0 16px; width: 16px; height: 16px; accent-color: var(--accent); }
label { display: grid; gap: 4px; min-width: 0; font-size: 11px; color: var(--text-secondary); }
input, select, footer button { font-size: 12px; padding: 8px; border: 1px solid var(--border-default); border-radius: 6px; color: var(--text-primary); background: var(--bg-surface); min-width: 0; }
input, select { width: 100%; height: 40px; }
:is(input,select,button):focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.hint { font-size: 11px; margin: 8px 0 0; }
footer button:hover { border-color: var(--accent); }
ol { list-style: decimal; padding-left: 18px; line-height: 1.6; overflow-wrap: anywhere; }
li { margin-bottom: 12px; }
footer { display: flex; justify-content: flex-end; gap: 8px; padding: var(--sp-4) var(--sp-5); border-top: 1px solid var(--border); }
footer button { padding-inline: 12px; }
.primary { background: var(--accent); border-color: var(--accent); color: var(--text-inverse); }
@media (max-width: 460px) {
  .modes span { padding-inline: 8px; }
  .grid { grid-template-columns: minmax(0,1fr) 82px; }
}
</style>
