import { computed, ref, watch } from 'vue'
import { EXPLORE_DEFAULT_KEY, storageUserId, userScopedStorageKey } from './storageScope'
import { useFeatures } from './useFeatures'
import { useTenant } from './useTenant'

type ExploreDefault = 'apm' | 'logs' | 'rum'

const { activeTenant, tenants, apmEnabled, loaded: tenantsLoaded, loadTenants } = useTenant()
const { features, loaded: featuresLoaded, loadFeatures } = useFeatures()
const signals = computed(() => tenants.value.find(t => t.name === activeTenant.value)?.signals)
const rumEnabled = computed(() => features.value.rum === true && signals.value?.rum !== false)
const choices = computed(() => [
  { id: 'apm', label: 'APM', enabled: apmEnabled.value },
  { id: 'logs', label: 'Logs', enabled: signals.value?.logs !== false },
  { id: 'rum', label: 'RUM', enabled: rumEnabled.value },
].filter(choice => choice.enabled))

const preferred = ref<ExploreDefault>('apm')
watch(storageUserId, userId => {
  const key = userScopedStorageKey(EXPLORE_DEFAULT_KEY, userId)
  preferred.value = 'apm'
  try {
    const value = key && localStorage.getItem(key)
    if (value === 'logs' || value === 'rum') preferred.value = value
  } catch { /* Browser storage is optional. */ }
}, { immediate: true, flush: 'sync' })

// Fall back for this tenant without overwriting the user's preference elsewhere.
const current = computed(() => choices.value.find(c => c.id === preferred.value)?.id ?? choices.value[0]?.id ?? 'logs')

function save(value: string): boolean {
  const key = userScopedStorageKey(EXPLORE_DEFAULT_KEY)
  if (!key || (value !== 'apm' && value !== 'logs' && value !== 'rum') || !choices.value.some(c => c.id === value)) return false
  try {
    if (value === 'apm') localStorage.removeItem(key)
    else localStorage.setItem(key, value)
    preferred.value = value
    return true
  } catch { return false }
}

export function useExploreDefault() {
  return { choices, current, save, rumEnabled, apmEnabled }
}

// Resolve the landing page before mounting a view so a RUM default never
// starts an APM query. Explicit links bypass this lookup entirely.
export async function exploreLanding() {
  if (!tenantsLoaded.value) await loadTenants()
  if (!featuresLoaded.value && (preferred.value === 'rum' || !choices.value.length)) await loadFeatures()
  if (current.value === 'rum') return { name: 'explore-rum' }
  return { name: 'explore', query: { mode: current.value === 'logs' ? 'logs' : 'traces' } }
}
