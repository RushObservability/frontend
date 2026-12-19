import type { RumHeatmapPoint } from '../types'

export interface HeatmapDot {
  x: number
  y: number
  radius: number
  /** 0..1, by click count relative to the busiest bucket. */
  intensity: number
}

/**
 * Place click buckets on a background that renders the recorded page at
 * `pageWidth` CSS pixels and is drawn `scale` times that size. `x_pct` is a
 * fraction of the clicking viewport's width and `y_px` a page offset, so both
 * map onto any width the same way. Points outside the drawn area are dropped.
 */
export function heatmapDots(points: RumHeatmapPoint[], pageWidth: number, pageHeight: number, scale: number): HeatmapDot[] {
  const max = points.reduce((most, point) => Math.max(most, point.count), 0)
  if (!max || pageWidth <= 0 || scale <= 0) return []
  const radius = Math.max(6, 14 * scale)
  return points
    .filter(point => point.x_pct >= 0 && point.x_pct <= 1 && point.y_px >= 0 && point.y_px <= pageHeight)
    .map(point => ({
      x: point.x_pct * pageWidth * scale,
      y: point.y_px * scale,
      radius,
      intensity: point.count / max,
    }))
}

/**
 * Turn the max-scroll histogram (sessions whose deepest scroll fell in each
 * 10% bucket) into "reached at least this depth" rows, shallowest first.
 */
export function scrollDepthRows(scroll: Array<{ depth_pct: number; sessions: number }>): Array<{ depth: number; sessions: number; share: number }> {
  const buckets = [...scroll].sort((a, b) => b.depth_pct - a.depth_pct)
  const total = buckets.reduce((sum, bucket) => sum + bucket.sessions, 0)
  let reached = 0
  const rows = buckets.map(bucket => {
    reached += bucket.sessions
    return { depth: bucket.depth_pct, sessions: reached, share: total ? reached / total : 0 }
  })
  return rows.reverse()
}
