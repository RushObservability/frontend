import type { eventWithTime, Replayer } from 'rrweb'

export type RrwebReplayer = Replayer
export type RrwebEvent = eventWithTime

/** rrweb stays out of the main bundle: only the session and heatmap pages load it. */
export async function loadReplayer(): Promise<typeof Replayer> {
  const [rrweb] = await Promise.all([import('rrweb'), import('rrweb/dist/style.css')])
  return rrweb.Replayer
}

/** Replay chunks come straight from storage; keep the ones rrweb can play, in time order. */
export function replayEvents(raw: unknown): RrwebEvent[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((event): event is RrwebEvent => !!event && typeof event === 'object' && typeof (event as { timestamp?: unknown }).timestamp === 'number' && typeof (event as { type?: unknown }).type === 'number')
    .sort((a, b) => a.timestamp - b.timestamp)
}

/** rrweb EventType.FullSnapshot; a replay cannot render without one. */
export const FULL_SNAPSHOT = 2

/** Scale a recorded viewport to fit a box without upscaling. */
export function fitScale(width: number, height: number, boxWidth: number, boxHeight: number): number {
  if (width <= 0 || height <= 0 || boxWidth <= 0) return 1
  return Math.min(1, boxWidth / width, boxHeight > 0 ? boxHeight / height : 1)
}
