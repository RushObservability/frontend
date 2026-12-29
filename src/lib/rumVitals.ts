// Keep app list ratings and the overview's p75 guide on the same scale.
export const vitals: Record<string, { name: string; description: string; good: number; poor: number }> = {
  LCP: { name: 'Largest Contentful Paint', description: 'Time until the largest visible element renders.', good: 2500, poor: 4000 },
  INP: { name: 'Interaction to Next Paint', description: 'Delay between input and the next visual update.', good: 200, poor: 500 },
  CLS: { name: 'Cumulative Layout Shift', description: 'How much the layout shifts unexpectedly. This score has no unit.', good: 0.1, poor: 0.25 },
  FCP: { name: 'First Contentful Paint', description: 'Time until the first content appears.', good: 1800, poor: 3000 },
  TTFB: { name: 'Time to First Byte', description: 'Time until the first byte of the response arrives.', good: 800, poor: 1800 },
}

export function formatVitalValue(name: string, value: number): string {
  if (!Number.isFinite(value)) return '—'
  if (name === 'CLS') return value.toFixed(3)
  if (value >= 1000) return `${(value / 1000).toFixed(2)}s`
  return `${value.toFixed(0)}ms`
}

export function vitalRating(name: string, value: number): 'good' | 'needs-improvement' | 'poor' | 'unknown' {
  const thresholds = vitals[name]
  if (!thresholds || !Number.isFinite(value)) return 'unknown'
  if (value <= thresholds.good) return 'good'
  if (value <= thresholds.poor) return 'needs-improvement'
  return 'poor'
}
