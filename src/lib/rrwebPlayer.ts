import type { eventWithTime, playerConfig, Replayer } from 'rrweb'
import { CssomStyles, extractStyles } from './rrwebStyles'

export type RrwebReplayer = Replayer
export type RrwebEvent = eventWithTime

/** rrweb stays out of the main bundle: only the session and heatmap pages load it. */
async function loadReplayer(): Promise<typeof Replayer> {
  const [rrweb] = await Promise.all([import('rrweb'), import('rrweb/dist/style.css')])
  return rrweb.Replayer
}

/**
 * A Replayer that never puts inline styles into the replay iframe, which
 * inherits the app's CSP: recorded CSS and style attributes are applied
 * through CSSOM instead (see rrwebStyles.ts).
 */
export async function createReplayer(root: HTMLElement, events: RrwebEvent[], config: Partial<playerConfig> = {}): Promise<Replayer> {
  const Replayer = await loadReplayer()
  const styles = new CssomStyles()
  const player = new Replayer(extractStyles(events), {
    ...config,
    root,
    showWarning: false,
    mouseTail: false,
    // The virtual DOM writes style attributes when it syncs to the page; apply mutations directly instead.
    useVirtualDom: false,
    plugins: [styles.plugin],
  })
  // rrweb would inject its replay rules as an inline <style>; adopt them as a constructed sheet.
  const internals = player as unknown as { insertStyleRules: (documentElement: HTMLElement) => void }
  internals.insertStyleRules = documentElement => styles.adoptReplayerRules(documentElement.ownerDocument)
  player.on('flush', () => styles.flush())
  // The first snapshot can be built outside the event loop plugins see (on load, before any seek).
  player.on('fullsnapshot-rebuilded', event => styles.plugin.handler?.(event as RrwebEvent, false, { replayer: player }))
  return player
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
