import { describe, expect, it } from 'vitest'
import { candidateShare, checksBySignal, evidenceLink, findingSummary, formatBodyBytes, type WasteFinding, type WasteRule } from './noiseWaste'
const finding: WasteFinding = { id: 'f', rule_id: 'repeated_logs', service: 'checkout with spaces', signal: 'logs', source: 'logs', subject: '', confidence: 'review', candidate_records: 39, sampled_records: 100, candidate_body_bytes: 1000, first_observed: '', last_observed: '', evidence: [] }
describe('advisor evidence presentation', () => {
  it('separates missing sources from empty samples and counts groups per check', () => {
    const rules: WasteRule[] = (['logs', 'traces', 'metrics'] as const).map(signal => ({
      id: signal, signal, title: signal, threshold: '', recommendation: '', safeguard: '',
    }))
    const groups = checksBySignal({
      rules,
      sources: [
        { table: 'logs', signal: 'logs', status: 'available', sampled_records: 0, capped: false },
        { table: 'spans', signal: 'traces', status: 'unavailable', sampled_records: 0, capped: false },
        { table: 'metrics_sum', signal: 'metrics', status: 'available', sampled_records: 1000, capped: true },
        { table: 'metrics_gauge', signal: 'metrics', status: 'available', sampled_records: 200, capped: false },
      ],
      checks: [{ rule_id: 'metrics', evaluated_groups: 3, insufficient_groups: 2, findings: 0, status: 'no_candidates' }],
    })
    expect(groups.map(g => g.sampled)).toEqual([0, null, 1200])
    expect(groups[2]?.checks[0]).toMatchObject({ evaluated: 3, total: 5, insufficient: 2 })
    expect(groups[1]?.checks[0]?.total).toBe(0)
  })
  it('explains the denominator and what a flagged record represents', () => {
    expect(findingSummary(finding)).toContain('39 of 100 low-severity logs were extra copies')
    expect(findingSummary({ ...finding, rule_id: 'metric_cardinality', sampled_records: 39 })).toContain('39 of 39 points carrying this attribute')
  })
  it('handles missing denominators and bounds visual shares', () => {
    expect(candidateShare(finding)).toBe(39)
    expect(candidateShare({ candidate_records: 1, sampled_records: 0 })).toBe(0)
    expect(candidateShare({ candidate_records: 200, sampled_records: 100 })).toBe(100)
  })
  it('labels content bytes independently of storage or billing', () => {
    expect(formatBodyBytes(0)).toBe('0 B')
    expect(formatBodyBytes(16384)).toBe('16 KiB')
    expect(formatBodyBytes(-1)).toBe('Not available')
  })
  it('preserves tenant-local service and exact sample window in Explore links', () => {
    expect(evidenceLink(finding, { from: 'from', to: 'to' })).toEqual({ name: 'explore', query: { mode: 'logs', service: 'checkout with spaces', from: 'from', to: 'to' } })
    expect(evidenceLink({ ...finding, signal: 'metrics', evidence: [{ label: 'Metric', value: '..' }] }, { from: '', to: '' })).toEqual({ name: 'metrics' })
  })
})
