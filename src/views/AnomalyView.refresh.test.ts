import { describe, expect, it } from 'vitest'
import source from './AnomalyView.vue?raw'
import { detectorQueries } from '../lib/anomalyQueries'

describe('anomaly live refresh', () => {
  it('separates gauges and counter rates and preserves split labels', () => {
    expect(detectorQueries(['cpu', 'disk_total', 'mem', 'requests_count'], ['zone'])).toEqual([
      { names: ['cpu', 'mem'], query: 'sum by (zone, __name__)({__name__=~"^(cpu|mem)$"})' },
      { names: ['disk_total', 'requests_count'], query: 'sum by (zone, __name__)(rate({__name__=~"^(disk_total|requests_count)$"}[5m]))' },
    ])
    expect(detectorQueries(['http.requests_total'])[0]?.query).toBe('sum(rate({__name__="http.requests_total"}[5m]))')
  })

  it('matches metric names literally even with regex and quoting characters', () => {
    const names = ['a.b', 'c|d', 'e"f', 'x[0]', 'a+b']
    const query = detectorQueries(names)[0]!.query
    const re = new RegExp(JSON.parse(query.slice(query.indexOf('"'), query.lastIndexOf('"') + 1)))
    for (const name of names) expect(re.test(name)).toBe(true)
    for (const name of ['axb', 'c', 'd', 'x0', 'aab', 'a.b.c']) expect(re.test(name)).toBe(false)
  })
})

describe('anomaly detector writes', () => {
  it('keeps the rule window on edit and shows why a save failed', () => {
    expect(source).not.toContain('window_secs: 3600')
    expect(source).toContain('window_secs: config.windowSecs')
    expect(source).toContain('eval_interval_secs: config.evalIntervalSecs')
    expect(source).not.toContain('catch { /* best effort */ }\n  config.name = newName')
    expect(source).toContain('<span v-if="editError" class="edit-error" role="alert">{{ editError }}</span>')
  })

  it('sends to every channel in turn and reports failures', () => {
    expect(source).not.toContain('failed silently')
    expect(source).not.toContain('await Promise.all(channels.value.map(')
    expect(source).toContain('await sendInTurn(targets, ch => api.notifyChannel(')
    expect(source).toContain('class="alert-picker-notice" role="status"')
  })
})
