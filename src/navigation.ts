import type { Features } from './composables/useFeatures'
import { frontendEdition } from './edition/manifest'

export type NavigationGroupId = 'observe' | 'respond' | 'integrations' | 'investigate' | 'control'

export type NavigationSubmenuId = 'telemetry-management'

export interface NavigationSubmenu {
  id: NavigationSubmenuId
  label: string
  icon: string
  group: NavigationGroupId
}

export interface NavigationItem {
  id: string
  label: string
  path: string
  icon: string
  group: NavigationGroupId
  routeNames: string[]
  submenu?: NavigationSubmenuId
  adminOnly?: boolean
  feature?: keyof Features
  /** Paid destination shown only when the current license carries this entitlement. */
  entitlement?: string
  enabledByDefault?: boolean
  requiresIntegrations?: boolean
  mobilePrimary?: boolean
  keywords?: string[]
}

export interface NavigationGroup {
  id: NavigationGroupId
  label: string
  items: NavigationItem[]
  submenus?: NavigationSubmenu[]
}

const guestRoutes = new Set([
  'explore', 'explore-rum', 'trace', 'dashboards', 'dashboard', 'services',
  'service-detail', 'metrics', 'profiles', 'noise-waste', 'telemetry-quality',
  'alerts', 'monitor-detail', 'anomaly', 'anomaly-detail', 'slos', 'slo-detail',
  'notebooks', 'notebook', 'deploys',
])

export function guestRoute(name: unknown): boolean {
  return typeof name === 'string' && guestRoutes.has(name)
}

export interface NavigationContext {
  isGuest?: boolean
  isAdmin: boolean
  features: Partial<Features>
  hasIntegrations: boolean
  hasEntitlement?: (entitlement: string) => boolean
}

export const NAVIGATION_GROUPS: Array<{ id: NavigationGroupId; label: string }> = [
  { id: 'observe', label: 'Observe' },
  { id: 'respond', label: 'Respond' },
  { id: 'integrations', label: 'Integrations' },
  { id: 'investigate', label: 'Investigate' },
  { id: 'control', label: 'Control' },
]

export const NAVIGATION_SUBMENUS: NavigationSubmenu[] = [
  { id: 'telemetry-management', label: 'Telemetry management', icon: '◫', group: 'control' },
]

export const NAVIGATION_ITEMS: NavigationItem[] = [
  {
    id: 'explore', label: 'Explore', path: '/', icon: '⌁', group: 'observe',
    routeNames: ['explore', 'explore-rum', 'trace', 'logs', 'traces', 'log-views'], mobilePrimary: true,
    keywords: ['search', 'traces', 'logs', 'apm'],
  },
  {
    id: 'services', label: 'Services', path: '/services', icon: '◇', group: 'observe',
    routeNames: ['services', 'service-detail'], mobilePrimary: true,
    keywords: ['catalog', 'service map'],
  },
  {
    id: 'dashboards', label: 'Dashboards', path: '/dashboards', icon: '▦', group: 'observe',
    routeNames: ['dashboards', 'dashboard'], mobilePrimary: true,
    keywords: ['charts', 'graphs'],
  },
  {
    id: 'metrics', label: 'Metrics', path: '/metrics-browser', icon: '≋', group: 'observe',
    routeNames: ['metrics', 'metric-detail'], keywords: ['prometheus', 'timeseries'],
  },
  {
    id: 'rum', label: 'RUM', path: '/rum', icon: '◎', group: 'observe',
    routeNames: ['rum', 'rum-detail', 'rum-cohorts', 'rum-sessions', 'rum-session', 'rum-errors', 'rum-error', 'rum-analytics', 'rum-heatmaps', 'rum-settings'], feature: 'rum', enabledByDefault: true,
    keywords: ['browser', 'sessions', 'frontend'],
  },
  {
    id: 'profiles', label: 'Profiles', path: '/profiles', icon: '▥', group: 'observe',
    routeNames: ['profiles'], keywords: ['cpu', 'profiling', 'flame graph', 'performance'],
  },
  {
    id: 'alerts', label: 'Alerts', path: '/alerts', icon: '!', group: 'respond',
    routeNames: ['alerts', 'monitor-create', 'monitor-detail', 'monitor-edit', 'alert-rule-add', 'alert-rule-edit', 'alert-channel-add'],
    mobilePrimary: true, keywords: ['monitors', 'notifications'],
  },
  {
    id: 'anomaly', label: 'Anomaly', path: '/anomaly', icon: '∿', group: 'respond',
    routeNames: ['anomaly', 'anomaly-detail', 'anomaly-add'], keywords: ['detection'],
  },
  {
    id: 'slos', label: 'SLOs', path: '/slos', icon: '◉', group: 'respond',
    routeNames: ['slos', 'slo-detail'], keywords: ['reliability', 'objectives'],
  },
  {
    id: 'notebooks', label: 'Notebooks', path: '/notebooks', icon: '▤', group: 'respond',
    routeNames: ['notebooks', 'notebook'], keywords: ['incident', 'postmortem', 'notes', 'timeline'],
  },
  {
    id: 'deploys', label: 'Deploys', path: '/deploys', icon: '↑', group: 'respond',
    routeNames: ['deploys'], keywords: ['changes', 'releases'],
  },
  {
    id: 'sre-agent', label: 'SRE Agent', path: '/sre-agent', icon: '✦', group: 'investigate',
    routeNames: ['sre-agent', 'sre-agent-session', 'investigate'], feature: 'sre_agent', keywords: ['ai', 'troubleshoot', 'investigation'],
  },
  {
    id: 'integrations', label: 'Integrations', path: '/integrations', icon: '↔', group: 'integrations',
    routeNames: ['integrations', 'integration-page'], requiresIntegrations: true,
    keywords: ['database', 'kubernetes', 'argocd'],
  },
  {
    id: 'noise-waste', label: 'Noise & waste', path: '/noise-waste', icon: '◴', group: 'control', submenu: 'telemetry-management',
    routeNames: ['noise-waste'], keywords: ['noise', 'waste', 'volume', 'cost', 'sampling', 'cardinality'],
  },
  {
    id: 'telemetry-quality', label: 'Telemetry quality', path: '/telemetry-quality', icon: '◈', group: 'control', submenu: 'telemetry-management',
    routeNames: ['telemetry-quality'], keywords: ['instrumentation', 'quality', 'coverage', 'telemetry'],
  },
  {
    id: 'usage', label: 'Usage', path: '/usage', icon: '◫', group: 'control', submenu: 'telemetry-management',
    routeNames: ['usage'], keywords: ['storage', 'ingestion', 'stats'],
  },
  {
    id: 'capacity', label: 'Capacity', path: '/capacity', icon: '△', group: 'control', submenu: 'telemetry-management',
    routeNames: ['capacity'], adminOnly: true, keywords: ['cluster', 'resources'],
  },
  {
    id: 'audit', label: 'Audit', path: '/audit', icon: '✓', group: 'control',
    routeNames: ['audit'], adminOnly: true, keywords: ['events', 'security'],
  },
  {
    id: 'settings', label: 'Settings', path: '/settings', icon: '⚙', group: 'control',
    routeNames: ['settings'], adminOnly: true, keywords: ['configuration', 'users', 'auth'],
  },
  ...frontendEdition.navigationItems,
]

export function navigationItemVisible(item: NavigationItem, context: NavigationContext): boolean {
  if (context.isGuest && !guestRoute(item.id)) return false
  if (item.adminOnly && !context.isAdmin) return false
  if (item.entitlement && !context.hasEntitlement?.(item.entitlement)) return false
  if (item.requiresIntegrations && !context.hasIntegrations) return false
  if (item.feature) {
    const value = context.features[item.feature]
    return value === undefined ? item.enabledByDefault === true : Boolean(value)
  }
  return true
}

export function visibleNavigationGroups(context: NavigationContext): NavigationGroup[] {
  return NAVIGATION_GROUPS.map(group => {
    const items = NAVIGATION_ITEMS.filter(item => item.group === group.id && navigationItemVisible(item, context))
    return {
      ...group,
      items,
      submenus: NAVIGATION_SUBMENUS.filter(submenu => submenu.group === group.id && items.some(item => item.submenu === submenu.id)),
    }
  }).filter(group => group.items.length > 0)
}

export function navigationItemIsActive(item: NavigationItem, routeName: string | null | undefined): boolean {
  return typeof routeName === 'string' && item.routeNames.includes(routeName)
}
