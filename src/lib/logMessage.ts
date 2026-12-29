export interface LogEntry {
  key: string
  timestamp: number
  service_name: string
  trace_id: string
  span_id: string
  level: string
  message: string
  event_name: string
  event_attrs: Record<string, unknown>
  resource_attrs: Record<string, string>
  span_http_method: string
  span_http_path: string
  _sourceRowIndex: number
  _sourceLogIndex: number
  _detailLoaded: boolean
  _source: 'span' | 'otel'
}

export function isJsonStr(s: string): boolean {
  const t = s.trim()
  return (t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))
}

export function prettyJson(s: string): string {
  try { return JSON.stringify(JSON.parse(s), null, 2) } catch { return s }
}

/**
 * Split pretty-printed JSON into coloured tokens for the log detail body.
 *
 * Returns tokens rather than markup on purpose: log bodies are attacker-controlled,
 * so this is rendered through `v-for` + text interpolation, never a raw HTML sink.
 */
type JsonToken = { t: string; c: string }
export function jsonTokens(source: string): JsonToken[] {
  const out: JsonToken[] = []
  // key | string | number | literal | punctuation — anything else falls through as plain.
  const re = /("(?:\\.|[^"\\])*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)|\b(true|false|null)\b|([{}[\],])/g
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(source)) !== null) {
    if (m.index > last) out.push({ t: source.slice(last, m.index), c: 'jt-plain' })
    if (m[1] !== undefined) {
      // A string followed by a colon is a key, otherwise a value.
      out.push({ t: m[1], c: m[2] ? 'jt-key' : 'jt-str' })
      if (m[2]) out.push({ t: m[2], c: 'jt-punc' })
    } else if (m[3] !== undefined) out.push({ t: m[3], c: 'jt-num' })
    else if (m[4] !== undefined) out.push({ t: m[4], c: m[4] === 'null' ? 'jt-null' : 'jt-bool' })
    else if (m[5] !== undefined) out.push({ t: m[5], c: 'jt-punc' })
    last = re.lastIndex
  }
  if (last < source.length) out.push({ t: source.slice(last), c: 'jt-plain' })
  return out
}

// Keep parsing off the results hot path. Collector console logs often end in
// a structured object after a timestamp, severity, caller and human message.
function payloadOf(text: string) {
  const start = text.startsWith('[') && text.endsWith(']') ? 0 : text.indexOf('{')
  if (start < 0 || !/[}\]]$/.test(text) || text.length > 256 * 1024) return
  // A small JSON array can expand to tens of thousands of DOM rows.
  let values = 0
  try {
    const value: Record<string, unknown> | unknown[] = JSON.parse(text.slice(start), (_, v) => {
      if (++values > 1000) throw new RangeError()
      // Avoid showing a rounded numeric ID as if it were the original value.
      if (typeof v === 'number' && (!Number.isFinite(v) || (Number.isInteger(v) && !Number.isSafeInteger(v)))) {
        throw new RangeError()
      }
      return v
    })
    return { value, prefix: text.slice(0, start).trimEnd() }
  } catch { return }
}

export function inspectMessage(message: string) {
  const text = message.trim()
  const payload = payloadOf(text)
  const prefix = payload?.prefix ?? text
  const consoleLine = prefix.match(/^\d{4}-\d\d-\d\dT\S+\s+(?:trace|debug|info|warn(?:ing)?|error|fatal|panic)\s+(\S+:\d+)\s+(.+)$/is)
  const fields = { ...payload?.value } as Record<string, unknown>
  let title = consoleLine?.[2] || prefix
  if (!title) {
    for (const key of ['message', 'msg', 'body', 'event', 'error']) {
      const value = fields[key]
      if (typeof value === 'string' && value.trim()) {
        title = value
        delete fields[key]
        break
      }
    }
  }
  const error = typeof fields.error === 'string' && fields.error.trim() ? fields.error : ''
  if (error) delete fields.error
  return { title, caller: consoleLine?.[1], error, fields, payload }
}
