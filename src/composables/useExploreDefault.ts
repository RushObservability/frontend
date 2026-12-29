import { computed, ref, watch } from 'vue'
import { EXPLORE_DEFAULT_KEY, storageUserId, userScopedStorageKey } from './storageScope'
import { useFeatures } from './useFeatures'
import { useTenant } from './useTenant'

const { activeTenant, tenants, apmEnabled, loaded: tenantsLoaded, loadTenants } = useTenant()
const { features, loaded: featuresLoaded, loadFeatures } = useFeatures()
const signals = computed(() => tenants.value.find(t => t.name === activeTenant.value)?.signals)
const rumEnabled = computed(() => features.value.rum === true && signals.value?.rum !== false)
const choices = computed(() => [
  { id: 'apm', label: 'APM', enabled: apmEnabled.value },
  { id: 'logs', label: 'Logs', enabled: signals.value?.logs !== false },
  { id: 'rum', label: 'RUM', enabled: rumEnabled.value },
].filter(choice => choice.enabled))

const preferred = ref<string | null>(null)
watch(storageUserId, userId => {
  const key = userScopedStorageKey(EXPLORE_DEFAULT_KEY, userId)
  preferred.value = null
  try {
    if (key) preferred.value = localStorage.getItem(key)
  } catch { /* Browser storage is optional. */ }
}, { immediate: true, flush: 'sync' })

// Fall back for this tenant without overwriting the user's preference elsewhere.
const globalChoice = computed(() =>
  choices.value.find(c => c.id === features.value.explore_default) ?? choices.value[0],
)
const current = computed(() => choices.value.find(c => c.id === preferred.value)?.id ?? 'global')

function save(value: string): boolean {
  const key = userScopedStorageKey(EXPLORE_DEFAULT_KEY)
  if (!key || (value !== 'global' && !choices.value.some(c => c.id === value))) return false
  try {
    if (value === 'global') localStorage.removeItem(key)
    else localStorage.setItem(key, value)
    preferred.value = value === 'global' ? null : value
    return true
  } catch { return false }
}

export function useExploreDefault() {
  return { choices, globalChoice, current, save, rumEnabled, apmEnabled }
}

// Resolve the landing page before mounting a view so a RUM default never
// starts an APM query. Explicit links bypass this lookup entirely.
export async function exploreLanding(guest = false) {
  if (!guest && !tenantsLoaded.value) await loadTenants()
  if (!featuresLoaded.value) await loadFeatures()
  const view = current.value === 'global' ? globalChoice.value?.id ?? 'logs' : current.value
  if (view === 'rum') return { name: 'explore-rum' }
  return { name: 'explore', query: { mode: view === 'logs' ? 'logs' : 'traces' } }
}
