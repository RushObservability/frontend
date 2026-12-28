import { describe, expect, it } from 'vitest'
import source from './RumView.vue?raw'

describe('RUM app list', () => {
  it('limits per-app requests on older servers', () => {
    expect(source).toContain('await settleWithLimit(entries, 4,')
  })

  it('cancels older windows and only publishes the latest results', () => {
    expect(source).toContain('onCleanup(() => controller.abort())')
    const guard = source.lastIndexOf('if (controller.signal.aborted) return')
    expect(guard).toBeGreaterThan(source.indexOf('await api.rumVitals('))
    expect(guard).toBeLessThan(source.indexOf('appVitals.value = next'))
    expect(guard).toBeLessThan(source.lastIndexOf('loading.value = false'))
  })
})
