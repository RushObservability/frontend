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
 * Scroll-depth rows, shallowest first. Each bucket counts the sessions that
 * reached at least that depth, so the share is relative to the 0% bucket.
 */
export function scrollDepthRows(scroll: Array<{ depth_pct: number; sessions: number }>): Array<{ depth: number; sessions: number; share: number }> {
  const rows = [...scroll].sort((a, b) => a.depth_pct - b.depth_pct)
  const total = rows.reduce((most, row) => Math.max(most, row.sessions), 0)
  return rows.map(row => ({ depth: row.depth_pct, sessions: row.sessions, share: total ? row.sessions / total : 0 }))
}

/**
 * Viewport bounds for the clicks drawn over a background recording: within 10%
 * of its width (as PostHog's default viewport accuracy), so clicks made at
 * other layouts do not land on the wrong elements. Null without a meta event.
 */
export function viewportRange(events: Array<{ type: number; data: unknown }>): { viewport_min: number; viewport_max: number } | null {
  const width = Number((events.find(event => event.type === 4)?.data as { width?: number } | undefined)?.width)
  if (!(width > 0)) return null
  return { viewport_min: Math.round(width * 0.9), viewport_max: Math.round(width * 1.1) }
}
