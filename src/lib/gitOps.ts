import type { ArgoApp, ArgoAppDetail, FluxResource, FluxResourceDetail, FluxSource } from '../types'

export type GitOpsItem = ArgoApp | FluxResource | FluxSource
export type GitOpsDetail = ArgoAppDetail | FluxResourceDetail | FluxSource

export function readiness(ready: string) {
  return ready === 'True' ? 'Ready' : ready === 'False' ? 'Not ready' : 'Unknown'
}

export function statusTone(status: string) {
  switch (status) {
    case 'Healthy': case 'Ready': case 'Synced': case 'Succeeded': return 'ok'
    case 'Degraded': case 'Missing': case 'Not ready': case 'Failed': case 'Error': return 'error'
    case 'OutOfSync': case 'Progressing': case 'Suspended': case 'Reconciling': case 'Running': return 'warning'
    default: return 'neutral'
  }
}

// Flux conditions describe different predicates. Stalled=True is a problem, Ready=True is healthy.
export function conditionTone(type: string, status?: string) {
  if (!status) return /error|degraded/i.test(type) ? 'error' : 'warning'
  if (type === 'Ready') return statusTone(readiness(status))
  if (status !== 'True') return 'neutral'
  if (/stalled|failed|failure|error/i.test(type)) return 'error'
  if (type === 'Reconciling') return 'warning'
  return 'neutral'
}

export function shortRevision(value: string) {
  return value.replace(/(^|[@:, ]+)([0-9a-f]{12,})(?=$|,)/gi, (_, prefix, hash) => prefix + hash.slice(0, 7))
}

export function detailLocation(name: string, kind?: string) {
  return kind ? { name: 'fluxcd-detail', params: { kind, name } } : { name: 'argocd-detail', params: { name } }
}

export function investigate(item: GitOpsItem | GitOpsDetail) {
  if ('url' in item) return
  const argo = 'health_status' in item
  const subject = argo ? 'ArgoCD application ' + item.name : 'Flux ' + item.kind + ' ' + item.name
  const ctx = argo
    ? [item.project, item.dest_namespace, item.health_status, item.sync_status, item.repo, item.path]
    : [item.namespace, readiness(item.ready), item.suspended ? 'Suspended' : '', item.source,
        'revision' in item ? item.revision : item.last_applied_revision, item.message]
  return { path: '/investigate', query: { q: 'Investigate ' + subject, ctx: [subject, ...ctx].filter(Boolean).join(' · ') } }
}
