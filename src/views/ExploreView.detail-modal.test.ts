import { describe, expect, it } from 'vitest'
import source from './ExploreView.vue?raw'
import metrics from '../components/TraceServiceMetrics.vue?raw'

function between(start: string, end: string): string {
  const from = source.indexOf(start)
  const to = source.indexOf(end, from + start.length)
  expect(from, `missing ${start}`).toBeGreaterThanOrEqual(0)
  expect(to, `missing ${end}`).toBeGreaterThan(from)
  return source.slice(from, to)
}

describe('Explore detail modal', () => {
  it('starts a new generation whenever a row opens or the modal closes', () => {
    expect(between('function resetDetailData()', '}')).toContain('detailGeneration++')
    expect(between('function openDetailModal(', 'async function openLogDetailModal(')).toContain('resetDetailData()')
    expect(between('async function openLogDetailModal(', 'const modalLogEntry = computed(')).toContain('resetDetailData()')
    expect(between('function closeDetailPanel()', 'function investigateLogEntry(')).toContain('resetDetailData()')
  })

  it('drops trace and APM responses for a row that is no longer open', () => {
    const load = between('async function loadTraceData(', 'function selectTraceSpan(')
    expect(load).toContain('const generation = detailGeneration')
    expect(load).toContain('if (generation !== detailGeneration) return')
    expect(load.match(/if \(generation === detailGeneration\) expandedTrace/g)).toHaveLength(2)
    expect(metrics).toContain('onCleanup(() => controller.abort())')
    expect(metrics).toContain('if (!controller.signal.aborted) buckets.value')
  })
})
