import { ref, computed, readonly } from 'vue'
import type { AuthUser } from '../types'
import { useApi } from './useApi'
import { setGuestTenants } from './useTenant'
import { advanceSessionGeneration, assertCurrentSession, getSessionGeneration, markSessionActive, onSessionExpired, reportSessionExpired } from './authSession'
import { clearAllScopedStorage, setStorageUserId, storageUserId } from './storageScope'
import { invalidateAnalyticsRequests } from '../lib/analyticsRequestCache'
import { pausePollingTasks, resumePollingTasks, stopPollingTasks } from './usePollingTask'

const user = ref<AuthUser | null>(null)
const isGuest = ref(false)
const checked = ref(false)
const loading = ref(false)
const sessionActivityIntervalMs = ref(5 * 60 * 1_000)
const sessionIdleDeadlineMs = ref<number | null>(null)
let supportsActivityEndpoint = false
let refreshPromise: Promise<void> | null = null
let checkPromise: Promise<void> | null = null
let loggingOut = false

const isAuthenticated = computed(() => !!user.value)
const isAdmin = computed(() => user.value?.role === 'admin')
const canWrite = computed(() => user.value?.role === 'admin' || user.value?.role === 'write')

const { login: apiLogin, logout: apiLogout, getMe } = useApi()

function applySessionPolicy(policy: { activity_interval_seconds?: number; idle_remaining_seconds?: number; idle_timeout_seconds?: number } | undefined, requestedAt: number): void {
  // Older APIs renew GET /auth/me. Keep rolling frontend/API upgrades usable.
  supportsActivityEndpoint = Number.isFinite(policy?.idle_timeout_seconds)
  const seconds = Number.isFinite(policy?.activity_interval_seconds)
    ? Math.max(30, Number(policy?.activity_interval_seconds)) : 300
  sessionActivityIntervalMs.value = seconds * 1_000
  const remaining = Number.isFinite(policy?.idle_remaining_seconds)
    ? Math.max(0, Number(policy?.idle_remaining_seconds)) : 2 * 60 * 60
  // Anchor before the request so a slow response or sleeping browser cannot
  // make an old server deadline appear newer than it is.
  sessionIdleDeadlineMs.value = requestedAt + remaining * 1_000
}

// Clear cached identity as soon as any authenticated transport reports a 401.
// The App shell owns the corresponding route change.
onSessionExpired(() => {
  stopPollingTasks()
  invalidateAnalyticsRequests({ userId: user.value?.id || storageUserId.value || undefined })
  user.value = null
  isGuest.value = false
  sessionIdleDeadlineMs.value = null
  setStorageUserId(null)
  clearAllScopedStorage()
  checked.value = true
  loading.value = false
})

// Logging out revokes the cookie every tab shares, but the other tabs would
// keep showing loaded data until their next request. Tell them right away.
const authChannel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('rush-auth')
if (authChannel) {
  authChannel.onmessage = (event) => {
    if (event.data === 'logout' && user.value) reportSessionExpired()
  }
}

async function checkSession(): Promise<void> {
  if (checked.value) return
  if (checkPromise) return checkPromise
  const generation = getSessionGeneration()
  loading.value = true
  const requestedAt = Date.now()
  const operation = (async () => {
    try {
      const response = await getMe()
      if (generation !== getSessionGeneration()) return
      isGuest.value = response.guest === true
      if (response.guest) {
        user.value = null
        sessionIdleDeadlineMs.value = null
        setStorageUserId(null)
        setGuestTenants(response.tenants ?? [{ name: 'default' }])
      } else {
        user.value = response.user
        applySessionPolicy(response.session, requestedAt)
        setStorageUserId(user.value.id)
      }
      markSessionActive()
    } catch {
      if (generation !== getSessionGeneration()) return
      user.value = null
      isGuest.value = false
      sessionIdleDeadlineMs.value = null
      setStorageUserId(null)
      clearAllScopedStorage()
    } finally {
      if (generation === getSessionGeneration()) {
        checked.value = true
        loading.value = false
      }
    }
  })()
  checkPromise = operation
  try { await operation } finally { if (checkPromise === operation) checkPromise = null }
}

async function login(username: string, password: string): Promise<void> {
  const generation = advanceSessionGeneration()
  checkPromise = null
  refreshPromise = null
  user.value = null
  sessionIdleDeadlineMs.value = null
  setStorageUserId(null)
  clearAllScopedStorage()
  checked.value = true
  loading.value = false
  const requestedAt = Date.now()
  const res = await apiLogin(username, password)
  assertCurrentSession(generation)
  invalidateAnalyticsRequests()
  isGuest.value = false
  user.value = res.user
  applySessionPolicy(res.session, requestedAt)
  setStorageUserId(res.user.id)
  checked.value = true
  markSessionActive()
}

async function refreshSession(activity = true): Promise<void> {
  if ((!user.value && !isGuest.value) || loggingOut) return
  if (refreshPromise) return refreshPromise
  const expectedUserId = user.value?.id
  const generation = getSessionGeneration()

  const operation = (async () => {
    try {
      const requestedAt = Date.now()
      const response = await getMe(!isGuest.value && activity && supportsActivityEndpoint)
      if (generation !== getSessionGeneration() || user.value?.id !== expectedUserId) return
      if (isGuest.value && response.guest) {
        if (response.tenants) setGuestTenants(response.tenants)
        return
      }
      if (response.guest) {
        reportSessionExpired()
        return
      }
      if (!response.user?.id) throw new Error('Invalid session response')
      // A different tab may have replaced the shared cookie. Do not reuse the
      // mounted page or caches under a different identity.
      if (response.user.id !== expectedUserId) {
        reportSessionExpired()
        return
      }
      user.value = response.user
      applySessionPolicy(response.session, requestedAt)
      setStorageUserId(response.user.id)
      markSessionActive()
    } catch (error) {
      if (generation === getSessionGeneration()) throw error
    }
  })()
  refreshPromise = operation

  try {
    await operation
  } finally {
    if (refreshPromise === operation) refreshPromise = null
  }
}

async function logout(): Promise<void> {
  // Keep the local identity when server-side revocation fails so the UI does
  // not claim the user is logged out while the session bearer remains valid.
  pausePollingTasks()
  loggingOut = true
  const generation = getSessionGeneration()
  try {
    await apiLogout()
  } catch (error) {
    if (generation !== getSessionGeneration()) return
    resumePollingTasks()
    throw error
  } finally {
    loggingOut = false
  }
  if (generation !== getSessionGeneration()) return
  advanceSessionGeneration()
  checkPromise = null
  refreshPromise = null
  stopPollingTasks()
  invalidateAnalyticsRequests({ userId: user.value?.id || storageUserId.value || undefined })
  user.value = null
  sessionIdleDeadlineMs.value = null
  setStorageUserId(null)
  clearAllScopedStorage()
  checked.value = false
  authChannel?.postMessage('logout')
}

export function useAuth() {
  return {
    user: readonly(user),
    isAuthenticated,
    isGuest: readonly(isGuest),
    isAdmin,
    canWrite,
    checked: readonly(checked),
    loading: readonly(loading),
    sessionActivityIntervalMs: readonly(sessionActivityIntervalMs),
    sessionIdleDeadlineMs: readonly(sessionIdleDeadlineMs),
    checkSession,
    refreshSession,
    login,
    logout,
  }
}
