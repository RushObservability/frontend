import { metricSelector } from './promqlNames'

const counterSuffixes = ['_total', '_count', '_sum', '_bucket', '_created']

// Match only the names selected by the pattern worker, including dotted OTel names.
export function detectorQueries(names: string[], labels: string[] = []) {
  const gauges: string[] = []
  const counters: string[] = []
  for (const name of names) {
    const group = counterSuffixes.some(suffix => name.endsWith(suffix)) ? counters : gauges
    group.push(name)
  }
  return [gauges, counters].filter(group => group.length).map(group => {
    let selector = metricSelector(group[0]!)
    const by = new Set(labels)
    if (group.length > 1) {
      by.add('__name__')
      const escaped = group.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      selector = '{__name__=~' + JSON.stringify('^(' + escaped.join('|') + ')$') + '}'
    }
    const expression = group === counters ? `rate(${selector}[5m])` : selector
    const sum = by.size ? `sum by (${[...by].join(', ')})` : 'sum'
    return { names: group, query: `${sum}(${expression})` }
  })
}
