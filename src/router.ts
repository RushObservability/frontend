import { installRouterHealth } from './lib/applicationHealth'
import { createRouter, createWebHistory } from 'vue-router'
import { useAuth } from './composables/useAuth'
import { useFeatures } from './composables/useFeatures'
import { guestRoute } from './navigation'
import { exploreLanding } from './composables/useExploreDefault'
import { useTenant } from './composables/useTenant'
import { frontendEdition } from './edition/manifest'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: '/profiles',
      name: 'profiles',
      component: () => import('./views/ProfilesView.vue'),
    },
    {
      path: '/login',
      name: 'login',
      component: () => import('./views/LoginView.vue'),
      meta: { public: true },
    },
    {
      path: '/',
      name: 'explore',
      component: () => import('./views/ExploreView.vue'),
    },
    {
      path: '/explore/rum',
      name: 'explore-rum',
      component: () => import('./views/ExploreRumView.vue'),
    },
    {
      path: '/trace/:traceId',
      name: 'trace',
      component: () => import('./views/TraceView.vue'),
      props: true,
    },
    {
      path: '/services',
      name: 'services',
      component: () => import('./views/ServicesView.vue'),
    },
    {
      path: '/noise-waste',
      name: 'noise-waste',
      component: () => import('./views/NoiseWasteView.vue'),
    },
    {
      path: '/telemetry-quality',
      name: 'telemetry-quality',
      component: () => import('./views/TelemetryQualityView.vue'),
    },
    {
      path: '/services/:serviceName',
      name: 'service-detail',
      component: () => import('./views/ServiceDetailView.vue'),
      props: true,
    },
    {
      path: '/logs',
      name: 'logs',
      redirect: '/?mode=logs',
    },
    {
      path: '/traces',
      name: 'traces',
      redirect: '/?mode=traces',
    },
    {
      path: '/metrics-browser',
      name: 'metrics',
      component: () => import('./views/MetricsView.vue'),
    },
    {
      path: '/dashboards',
      name: 'dashboards',
      component: () => import('./views/DashboardsListView.vue'),
    },
    {
      path: '/dashboards/:id',
      name: 'dashboard',
      component: () => import('./views/DashboardView.vue'),
      props: true,
    },
    {
      path: '/notebooks',
      name: 'notebooks',
      component: () => import('./views/NotebooksListView.vue'),
    },
    {
      path: '/notebooks/:id',
      name: 'notebook',
      component: () => import('./views/NotebookView.vue'),
      props: true,
    },
    {
      path: '/alerts',
      name: 'alerts',
      component: () => import('./views/MonitorsView.vue'),
    },
    {
      path: '/alerts/new',
      name: 'monitor-create',
      component: () => import('./views/MonitorCreateView.vue'),
    },
    {
      // Preserve metric alert links created before the alert routes were renamed.
      path: '/alerts/rules/add',
      redirect: to => ({ name: 'monitor-create', query: to.query, hash: to.hash }),
    },
    {
      path: '/alerts/:id',
      name: 'monitor-detail',
      component: () => import('./views/MonitorDetailView.vue'),
      props: true,
    },
    {
      path: '/alerts/:id/edit',
      name: 'monitor-edit',
      component: () => import('./views/MonitorEditView.vue'),
      props: true,
    },
    {
      path: '/alerts/channels/add',
      name: 'alert-channel-add',
      component: () => import('./views/AlertChannelAddView.vue'),
    },
    {
      // Detection rules were folded into Alerts. Preserve old bookmarks.
      path: '/detection/:pathMatch(.*)*',
      redirect: '/alerts',
    },
    {
      path: '/slos',
      name: 'slos',
      component: () => import('./views/SlosView.vue'),
    },
    {
      path: '/slos/:sloId',
      name: 'slo-detail',
      component: () => import('./views/SloDetailView.vue'),
      props: true,
    },
    {
      path: '/deploys',
      name: 'deploys',
      component: () => import('./views/DeploysView.vue'),
    },
    {
      path: '/funnels',
      name: 'funnels',
      component: () => import('./views/FunnelsView.vue'),
    },
    {
      path: '/stats/metrics/:metricName',
      name: 'metric-detail',
      component: () => import('./views/MetricDetailView.vue'),
      props: true,
    },
    {
      // Legacy stats links now land in the Usage sub-pages.
      path: '/stats/:tab?',
      redirect: to => ({ name: 'usage', params: { tab: to.params.tab } }),
    },
    {
      path: '/usage/:tab?',
      name: 'usage',
      component: () => import('./views/UsageView.vue'),
    },
    {
      path: '/capacity',
      name: 'capacity',
      component: () => import('./views/CapacityView.vue'),
      meta: { requiresAdmin: true },
    },
    {
      path: '/rum',
      name: 'rum',
      component: () => import('./views/RumView.vue'),
    },
    {
      path: '/rum/:appName',
      name: 'rum-detail',
      // Old session links should never start an overview read or change the saved lookback.
      beforeEnter: to => {
        const sessionId = to.query.session
        if (typeof sessionId === 'string' && sessionId) {
          return { name: 'rum-session', params: { appName: to.params.appName, sessionId }, replace: true }
        }
      },
      component: () => import('./views/RumDetailView.vue'),
      props: true,
    },
    {
      path: '/rum/:appName/returning-users',
      name: 'rum-cohorts',
      component: () => import('./views/RumCohortsView.vue'),
      props: true,
    },
    {
      path: '/rum/:appName/sessions',
      name: 'rum-sessions',
      component: () => import('./views/RumSessionsView.vue'),
      props: true,
    },
    {
      path: '/rum/:appName/sessions/:sessionId',
      name: 'rum-session',
      component: () => import('./views/RumSessionView.vue'),
      props: true,
    },
    {
      path: '/rum/:appName/errors',
      name: 'rum-errors',
      component: () => import('./views/RumErrorsView.vue'),
      props: true,
    },
    {
      path: '/rum/:appName/errors/:fingerprint',
      name: 'rum-error',
      component: () => import('./views/RumErrorDetailView.vue'),
      props: true,
    },
    {
      path: '/rum/:appName/analytics',
      name: 'rum-analytics',
      component: () => import('./views/RumAnalyticsView.vue'),
      props: true,
    },
    {
      path: '/rum/:appName/heatmaps',
      name: 'rum-heatmaps',
      component: () => import('./views/RumHeatmapsView.vue'),
      props: true,
    },
    {
      path: '/rum/:appName/settings',
      name: 'rum-settings',
      component: () => import('./views/RumSettingsView.vue'),
      props: true,
      meta: { requiresAdmin: true },
    },
    {
      // Replay links from before the session page.
      path: '/rum/:appName/replay/:sessionId',
      redirect: to => ({ name: 'rum-session', params: to.params, query: to.query }),
    },
    {
      path: '/integrations',
      name: 'integrations',
      component: () => import('./views/IntegrationsView.vue'),
    },
    {
      path: '/integrations/:addon/:page?',
      name: 'integration-page',
      component: () => import('./views/IntegrationsView.vue'),
    },
    {
      path: '/anomaly',
      name: 'anomaly',
      component: () => import('./views/AnomalyView.vue'),
    },
    {
      path: '/anomaly/rules/:ruleId',
      name: 'anomaly-detail',
      component: () => import('./views/AnomalyDetailView.vue'),
      props: true,
    },
    {
      path: '/anomaly/add',
      name: 'anomaly-add',
      component: () => import('./views/AnomalyAddView.vue'),
    },
    {
      path: '/investigate',
      name: 'investigate',
      component: () => import('./views/InvestigateView.vue'),
    },
    {
      path: '/sre-agent',
      name: 'sre-agent',
      component: () => import('./views/SreAgentView.vue'),
    },
    {
      path: '/sre-agent/:sessionId',
      name: 'sre-agent-session',
      component: () => import('./views/SreAgentView.vue'),
    },
    {
      // ArgoCD moved into the Integrations area; keep the old path as a redirect.
      path: '/argocd',
      redirect: '/integrations/argocd/applications',
    },
    {
      path: '/argocd/:name',
      name: 'argocd-detail',
      component: () => import('./components/GitOpsInspector.vue'),
      props: true,
    },
    {
      path: '/fluxcd',
      redirect: '/integrations/fluxcd/workloads',
    },
    {
      path: '/fluxcd/:kind/:name',
      name: 'fluxcd-detail',
      component: () => import('./components/GitOpsInspector.vue'),
      props: true,
    },
    {
      path: '/kubernetes',
      redirect: '/integrations/kubernetes/workloads',
    },
    {
      path: '/kubernetes/:kind/:namespace/:name',
      name: 'kubernetes-detail',
      component: () => import('./views/KubernetesDetailView.vue'),
      props: true,
    },
    {
      path: '/audit',
      name: 'audit',
      component: () => import('./views/AuditView.vue'),
      meta: { requiresAdmin: true },
    },
    {
      path: '/settings/log-views',
      name: 'log-views',
      component: () => import('./views/LogViewsView.vue'),
    },
    {
      path: '/settings',
      name: 'settings',
      component: () => import('./views/SettingsView.vue'),
      meta: { requiresAdmin: true },
    },
    {
      path: '/setup/sso',
      name: 'sso-setup',
      component: () => import('./views/SsoSetupView.vue'),
      meta: { public: true },
    },
    ...frontendEdition.routes,
  ],
})

installRouterHealth(router)

// A tenant named in a link survives the login redirect, which keeps only the path.
const PENDING_LINK_TENANT_KEY = 'rush_link_tenant'

function rememberLinkTenant(name: string): void {
  try { sessionStorage.setItem(PENDING_LINK_TENANT_KEY, name) } catch { /* storage may be unavailable */ }
}

function takeLinkTenant(): string {
  try {
    const name = sessionStorage.getItem(PENDING_LINK_TENANT_KEY) ?? ''
    sessionStorage.removeItem(PENDING_LINK_TENANT_KEY)
    return name
  } catch {
    return ''
  }
}

router.beforeEach(async (to) => {
  if (to.meta.public) return true

  const { isAuthenticated, isGuest, isAdmin, checked, checkSession } = useAuth()
  const linkTenant = typeof to.query.tenant === 'string' ? to.query.tenant.trim() : ''

  if (!checked.value) {
    await checkSession()
  }

  const guestAllowed = isGuest.value && guestRoute(to.name) && !to.query.saved
    && (!linkTenant || useTenant().tenants.value.some(t => t.name === linkTenant))
  if (!isAuthenticated.value && !guestAllowed) {
    if (linkTenant) rememberLinkTenant(linkTenant)
    // Preserve only the path (not query params) in the redirect to avoid
    // leaking sensitive query string values into the URL and server logs.
    return { name: 'login', query: { redirect: to.path } }
  }

  // `?tenant=<name>` (from shared or MCP links) selects the tenant, then is
  // removed from the URL so it does not linger in later navigation.
  // A pending login link belongs to the account that signs in, never a guest.
  const requestedTenant = guestAllowed ? linkTenant : linkTenant || takeLinkTenant()
  if (requestedTenant) {
    const { tenant: _tenant, ...query } = to.query
    const target = { path: to.path, query, hash: to.hash }
    const outcome = await useTenant().applyLinkedTenant(requestedTenant)
    if (outcome === 'switched') {
      // Reload so every view and request starts on the new tenant.
      window.location.replace(router.resolve(target).href)
      return false
    }
    if (linkTenant) return { ...target, replace: true }
  }

  if (to.meta.requiresAdmin && !isAdmin.value) {
    return { name: 'explore' }
  }

  if (to.name === 'explore' && !to.hash && !Object.keys(to.query).length) {
    return exploreLanding(guestAllowed)
  }

  if (guestAllowed) {
    const { loaded, loadFeatures } = useFeatures()
    if (!loaded.value) await loadFeatures()
  }

  return true
})

export default router
