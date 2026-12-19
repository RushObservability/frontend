import { describe, expect, it } from 'vitest'
import { fitScale, replayEvents } from './rrwebPlayer'

describe('replay helpers', () => {
  it('keeps playable events in time order', () => {
    expect(replayEvents([{ type: 3, timestamp: 20 }, null, { type: 4 }, 'x', { type: 2, timestamp: 10 }]))
      .toEqual([{ type: 2, timestamp: 10 }, { type: 3, timestamp: 20 }])
    expect(replayEvents(undefined)).toEqual([])
  })

  it('fits a recorded viewport into the player box without upscaling', () => {
    expect(fitScale(1280, 720, 640, 720)).toBe(0.5)
    expect(fitScale(1280, 720, 1280, 360)).toBe(0.5)
    expect(fitScale(400, 300, 1280, 720)).toBe(1)
    expect(fitScale(0, 0, 100, 100)).toBe(1)
  })
})
