import type { RetentionMatch, RetentionTerm, TenantRetentionRule } from '../types'
import { completionPrefix, searchParts } from './logAutocomplete'
import { comparisonOperators } from './searchComparison'

export type Signal = TenantRetentionRule['signal']
const fields = {
  logs: ['service_name', 'url', 'level', 'severity_text', 'severity_number', 'trace_id', 'span_id', 'scope_name', 'body', 'http_status_code', 'severity', 'status_code'],
  traces: ['service_name', 'url', 'span_name', 'status', 'duration_ns', 'http_status_code', 'http_method', 'http_path', 'trace_id', 'span_id', 'parent_span_id', 'kind', 'level', 'error'],
  metrics: ['metric_name'],
}
const ops = { '=': 'eq', '!=': 'neq', '~': 'contains', '=~': 'regex', '>': 'gt', '>=': 'gte', '<': 'lt', '<=': 'lte' } as const
const numeric = ['duration_ns', 'http_status_code', 'status_code', 'severity_number', 'error']
const logStatusAliases = ['http.status_code', 'http.response.status_code']
const scoped = /^(resource|log|attributes|body|metadata)\./
const dotted = /^[\w-]+(?:\.[\w/-]+)+$/

// Keep literal metadata keys distinct from scoped fields, even on older policies.
function metadataName(key: string) {
  if (dotted.test(key) && !scoped.test(key) && !logStatusAliases.includes(key)) return key
  return 'metadata.' + encodeURIComponent(key).replaceAll("'", '%27').replaceAll('!', '%21').replaceAll('~', '%7E')
}

export function retentionFields(signal: Signal, keys: string[]) {
  const builtins = fields[signal]
  const recent = keys.map(metadataName)
  // Leave room for recent tenant attributes in the first page of suggestions.
  return [...builtins.slice(0, 6), ...recent.slice(0, 6), ...builtins.slice(6), ...recent.slice(6)]
}

export function retentionField(signal: Signal, name: string): Pick<RetentionTerm, 'field' | 'key'> | undefined {
  if (signal === 'metrics') return name === 'metric_name' ? { field: name } : undefined
  if (signal === 'logs' && logStatusAliases.includes(name)) return { field: 'explore', key: 'http_status_code' }
  if (name === 'service_name' || name === 'url') return { field: name }
  if (name.startsWith('metadata.')) {
    try {
      const key = decodeURIComponent(name.slice(9))
      if (key && key === key.trim() && !/\p{Cc}/u.test(key) && new TextEncoder().encode(key).length <= 128) return { field: 'metadata', key }
    } catch { /* Malformed percent escape. */ }
    return
  }
  if (fields[signal].includes(name)) return { field: 'explore', key: name }
  if (!dotted.test(name) || name.length - (scoped.exec(name)?.[0].length ?? 0) > 128) return
  if (!scoped.test(name)) return { field: 'metadata', key: name }
  if (name.startsWith('resource.') || (signal === 'traces' ? name.startsWith('attributes.') :
    name.startsWith('log.') || /^body(?:\.\w+)+$/.test(name))) return { field: 'explore', key: name }
}

export function retentionOperators(signal: Signal, name: string, keep: boolean) {
  const target = retentionField(signal, name)
  if (!target) return []
  const range = target.field === 'metadata' || numeric.includes(target.key ?? name) || scoped.test(name)
  return [...comparisonOperators.filter(op => op === '=' || (op === '!=' ? !keep && name !== 'url' : range)), '~', '=~']
}

function readValue(raw: string): string {
  if (raw.startsWith('"')) {
    try { return JSON.parse(raw) } catch { throw new Error('Check the double quotes and escapes in the value.') }
  }
  if (/^'(?:[^'\\]|\\.)*'$/.test(raw)) return completionPrefix(raw)
  if (/["']|^[=<>!~]|[=<>]/.test(raw)) throw new Error('Check the operator or put the value in double quotes.')
  return raw
}

export function parseRetentionSearch(signal: Signal, query: string, keep = false): RetentionMatch {
  const terms = searchParts(query, true).map(({ comparison }): RetentionTerm => {
    if (!comparison) throw new Error('Use field comparisons only. Separate them with spaces to match all.')
    const { field, operator } = comparison
    const target = retentionField(signal, field)
    if (!target) throw new Error(signal === 'metrics' ? 'Use metric_name for metrics.' : 'Choose a suggested field or use metadata.key for a custom attribute.')
    if (!retentionOperators(signal, field, keep).includes(operator)) throw new Error(`Cannot use ${operator} with ${field} here.`)
    const value = readValue(comparison.value)
    if (!value || value.trim() !== value || /\p{Cc}/u.test(value) || new TextEncoder().encode(value).length > 256) {
      throw new Error(`Enter a value for ${field} of 1–256 bytes without outer spaces or control characters.`)
    }
    if (/[<>]/.test(operator) && (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) || !Number.isFinite(Number(value)))) {
      throw new Error(`Use a number for ${field}.`)
    }
    if (target.field === 'explore' && numeric.includes(target.key!) && ['=', '!='].includes(operator) && !/^\d+$/.test(value)) throw new Error(`Use a whole number for ${field}.`)
    return { ...target, op: ops[operator], value }
  })
  const [first, ...and] = terms
  if (!first) throw new Error('Enter at least one field comparison.')
  return and.length ? { ...first, and } : first
}

export function formatRetentionSearch(match: RetentionMatch) {
  return [match, ...match.and ?? []].map(term => {
    const name = term.field === 'metadata' ? metadataName(term.key!) : term.key ?? term.field
    const op = Object.keys(ops).find(key => ops[key as keyof typeof ops] === term.op)
    const value = op && /[<>]/.test(op) ? term.value : JSON.stringify(term.value)
    return name + op + value
  }).join(' ')
}
