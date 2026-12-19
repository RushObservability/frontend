import { describe, expect, it } from 'vitest'
import { heatmapDots, scrollDepthRows, viewportRange } from './rumHeatmap'

describe('heatmap scaling', () => {
  it('maps viewport fractions and page offsets onto the scaled background', () => {
    const dots = heatmapDots([
      { x_pct: 0.5, y_px: 200, count: 4, fixed: false },
      { x_pct: 0.25, y_px: 1000, count: 1, fixed: false },
    ], 1280, 2000, 0.5)
    expect(dots).toEqual([
      { x: 320, y: 100, radius: 7, intensity: 1 },
      { x: 160, y: 500, radius: 7, intensity: 0.25 },
    ])
  })

  it('drops points outside the page and handles empty input', () => {
    const dots = heatmapDots([
      { x_pct: 1.2, y_px: 10, count: 3, fixed: false },
      { x_pct: 0.1, y_px: 5000, count: 3, fixed: false },
      { x_pct: 0.1, y_px: 10, count: 3, fixed: true },
    ], 1000, 800, 1)
    expect(dots).toHaveLength(1)
    expect(dots[0]).toMatchObject({ x: 100, y: 10, radius: 14 })
    expect(heatmapDots([], 1000, 800, 1)).toEqual([])
    expect(heatmapDots([{ x_pct: 0.1, y_px: 1, count: 1, fixed: false }], 0, 800, 1)).toEqual([])
  })

  it('orders reach rows by depth relative to the sessions that loaded the page', () => {
    expect(scrollDepthRows([
      { depth_pct: 100, sessions: 1 },
      { depth_pct: 0, sessions: 4 },
      { depth_pct: 50, sessions: 2 },
    ])).toEqual([
      { depth: 0, sessions: 4, share: 1 },
      { depth: 50, sessions: 2, share: 0.5 },
      { depth: 100, sessions: 1, share: 0.25 },
    ])
    expect(scrollDepthRows([{ depth_pct: 0, sessions: 0 }])).toEqual([{ depth: 0, sessions: 0, share: 0 }])
  })
})

describe('viewportRange', () => {
  it('keeps clicks within 10% of the background recording width', () => {
    expect(viewportRange([{ type: 4, data: { href: 'https://x', width: 800, height: 600 } }])).toEqual({ viewport_min: 720, viewport_max: 880 })
    expect(viewportRange([{ type: 2, data: {} }])).toBeNull()
  })
})
