import type { Filter, RumBreakdownDimension, RumPageVitalRow } from '../types'
import { changePct } from './rumTime'

const DIMENSION_FIELDS: Record<RumBreakdownDimension, string> = {
  path: 'PagePath',
  entry_page: 'PagePath',
  exit_page: 'PagePath',
  referrer: 'Referrer',
  referrer_domain: 'Referrer',
  utm_source: 'UtmSource',
  utm_medium: 'UtmMedium',
  utm_campaign: 'UtmCampaign',
  browser: 'BrowserName',
  os: 'OsName',
  device: 'DeviceType',
  country: 'Country',
  language: 'Language',
}

/**
 * The event filter a clicked breakdown value adds to the whole tab. Entry and
 * exit pages narrow to events on that page, and a referrer domain matches any
 * referrer URL containing it.
 */
export function breakdownFilter(dimension: RumBreakdownDimension, value: string): Filter {
  if (dimension === 'referrer_domain' && value) return { field: 'Referrer', op: 'LIKE', value: `%${value}%` }
  return { field: DIMENSION_FIELDS[dimension], op: '=', value }
}

export function sameFilter(a: Filter, b: Filter): boolean {
  return a.field === b.field && a.op === b.op && a.value === b.value
}

/** Per-page vitals rows pivoted to one row per page, slowest LCP first. */
export function pivotPageVitals(rows: RumPageVitalRow[]): Array<{ page: string; vitals: Record<string, number> }> {
  const pages = new Map<string, Record<string, number>>()
  for (const row of rows) {
    const page = row.PagePath ?? row.page_path ?? ''
    const value = row.value ?? row.p75
    if (value == null || !Number.isFinite(value)) continue
    const vitals = pages.get(page) ?? {}
    vitals[row.VitalName] = value
    pages.set(page, vitals)
  }
  return [...pages].map(([page, vitals]) => ({ page, vitals })).sort((a, b) => (b.vitals.LCP ?? -1) - (a.vitals.LCP ?? -1))
}

/**
 * Change against the previous period. Rates compare in percentage points;
 * `good` says whether the move is an improvement.
 */
export function periodChange(current: number, previous: number, kind: 'count' | 'rate', higherIsBetter: boolean): { label: string; good: boolean } | null {
  const delta = kind === 'rate' ? (current - previous) * 100 : changePct(current, previous)
  if (delta === null || !Number.isFinite(delta)) return null
  const rounded = Math.round(delta * 10) / 10
  if (rounded === 0) return { label: kind === 'rate' ? '±0 pp' : '±0%', good: true }
  const sign = rounded > 0 ? '+' : '−'
  return { label: `${sign}${Math.abs(rounded)}${kind === 'rate' ? ' pp' : '%'}`, good: rounded > 0 === higherIsBetter }
}
