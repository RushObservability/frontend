import type { LocationQuery, LocationQueryRaw } from 'vue-router'
import type { Filter, RumSessionSort, RumSessionsRequest, RumSessionSummary } from '../types'
import { userScopedStorageKey } from '../composables/storageScope'

/** Session list filters, keyed by their URL query name. */
export const SESSION_FILTER_FIELDS = [
  { key: 'user', field: 'UserId', label: 'User ID' },
  { key: 'page', field: 'PagePath', label: 'Page' },
  { key: 'browser', field: 'BrowserName', label: 'Browser' },
  { key: 'os', field: 'OsName', label: 'OS' },
  { key: 'device', field: 'DeviceType', label: 'Device' },
  { key: 'environment', field: 'Environment', label: 'Environment' },
  { key: 'country', field: 'Country', label: 'Country' },
] as const

export type SessionFilterKey = typeof SESSION_FILTER_FIELDS[number]['key']
export const SESSION_FLAGS = ['has_error', 'has_replay', 'has_frustration'] as const
export type SessionFlag = typeof SESSION_FLAGS[number]
export const SESSION_SORTS: RumSessionSort[] = ['recent', 'errors', 'frustration', 'duration', 'activity']

export interface SessionFilterState {
  values: Partial<Record<SessionFilterKey, string>>
  flags: Partial<Record<SessionFlag, boolean>>
  sort: RumSessionSort
  /** Built-in "Frustration signals" view: sessions with frustration or errors, most frustrated first. */
  preset: '' | 'frustration'
}

const OWNED_KEYS = new Set<string>([...SESSION_FILTER_FIELDS.map(f => f.key), ...SESSION_FLAGS, 'sort', 'preset'])

function first(value: LocationQuery[string] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value
  return typeof raw === 'string' ? raw.trim() : ''
}

export function sessionStateFromQuery(query: LocationQuery): SessionFilterState {
  const values: SessionFilterState['values'] = {}
  for (const { key } of SESSION_FILTER_FIELDS) {
    const value = first(query[key])
    if (value) values[key] = value
  }
  const flags: SessionFilterState['flags'] = {}
  for (const flag of SESSION_FLAGS) if (first(query[flag]) === '1') flags[flag] = true
  const sort = first(query.sort) as RumSessionSort
  return {
    values,
    flags,
    sort: SESSION_SORTS.includes(sort) ? sort : 'recent',
    preset: first(query.preset) === 'frustration' ? 'frustration' : '',
  }
}

/** Write filter state into the URL, keeping query keys this list does not own (such as `t`). */
export function sessionStateToQuery(state: SessionFilterState, base: LocationQuery = {}): LocationQueryRaw {
  const query: LocationQueryRaw = Object.fromEntries(Object.entries(base).filter(([key]) => !OWNED_KEYS.has(key)))
  for (const { key } of SESSION_FILTER_FIELDS) {
    const value = state.values[key]?.trim()
    if (value) query[key] = value
  }
  for (const flag of SESSION_FLAGS) if (state.flags[flag]) query[flag] = '1'
  if (state.preset) query.preset = state.preset
  else if (state.sort !== 'recent') query.sort = state.sort
  return query
}

/**
 * The `/rum/sessions` requests for one page of the list. The API ANDs its
 * boolean filters, so the frustration preset ("frustration OR error") asks
 * twice and the caller merges the answers with `mergeSessionLists`.
 */
export function sessionsRequests(
  appName: string,
  state: SessionFilterState,
  timeRange: { from: string; to: string },
  page: number,
  pageSize: number,
): RumSessionsRequest[] {
  const filters: Filter[] = [{ field: 'AppName', op: '=', value: appName }]
  for (const { key, field } of SESSION_FILTER_FIELDS) {
    const value = state.values[key]?.trim()
    if (value) filters.push({ field, op: '=', value })
  }
  const base: RumSessionsRequest = {
    app_name: appName,
    time_range: timeRange,
    filters,
    sort: state.preset ? 'frustration' : state.sort,
    limit: pageSize,
    offset: state.preset ? 0 : page * pageSize,
  }
  for (const flag of SESSION_FLAGS) if (state.flags[flag]) base[flag] = true
  if (!state.preset) return [base]
  return [{ ...base, has_frustration: true }, { ...base, has_error: true }]
}

/**
 * Union of session lists by id, ranked like the frustration sort.
 * shortcut: only the first page of each list is merged, so the preset shows
 * the top `limit` sessions without paging; add an OR filter to the API to page it.
 */
export function mergeSessionLists(lists: RumSessionSummary[][], limit: number): RumSessionSummary[] {
  const byId = new Map<string, RumSessionSummary>()
  for (const list of lists) for (const session of list) byId.set(session.session_id, session)
  return [...byId.values()]
    .sort((a, b) => b.frustration_count - a.frustration_count || b.error_count - a.error_count || b.start.localeCompare(a.start))
    .slice(0, limit)
}

// ── Watched sessions (per user, this browser only) ──

const WATCHED_KEY = 'rum-watched-sessions'
const MAX_WATCHED = 1000
type KeyValueStore = Pick<Storage, 'getItem' | 'setItem'>

function browserStorage(): KeyValueStore | undefined {
  try { return globalThis.localStorage } catch { return undefined }
}

export function watchedSessions(storage = browserStorage(), key = userScopedStorageKey(WATCHED_KEY)): Set<string> {
  if (!storage || !key) return new Set()
  try {
    const ids: unknown = JSON.parse(storage.getItem(key) || '[]')
    return new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [])
  } catch {
    return new Set()
  }
}

export function markSessionWatched(id: string, storage = browserStorage(), key = userScopedStorageKey(WATCHED_KEY)): void {
  if (!storage || !key || !id) return
  const ids = [...watchedSessions(storage, key)].filter(existing => existing !== id)
  ids.push(id)
  try { storage.setItem(key, JSON.stringify(ids.slice(-MAX_WATCHED))) } catch { /* storage may be full or unavailable */ }
}
