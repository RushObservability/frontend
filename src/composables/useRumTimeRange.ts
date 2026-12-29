import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { applyTimeRangeOverride, DEFAULT_TIME_RANGE_MINUTES, useTimeRangePreference } from './useTimeRangePreference'

/**
 * The shared lookback for RUM tab pages. `?t=<minutes>` in a link overrides
 * it, and changes are written back so the tab links carry the same window.
 */
export function useRumTimeRange() {
  const route = useRoute()
  const router = useRouter()
  const minutes = useTimeRangePreference()
  applyTimeRangeOverride(route.query.t)

  const end = ref(new Date())
  function refresh() {
    end.value = new Date()
  }

  watch(minutes, value => {
    refresh()
    const query = { ...route.query, t: value === DEFAULT_TIME_RANGE_MINUTES ? undefined : String(value) }
    void router.replace({ query })
  })

  const timeRange = computed(() => {
    const to = end.value
    return { from: new Date(to.getTime() - minutes.value * 60_000).toISOString(), to: to.toISOString() }
  })

  return { minutes, timeRange, refresh }
}
