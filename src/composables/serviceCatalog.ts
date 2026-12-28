import type { ServiceGraph } from '../types'
import { onSessionChanged } from './authSession'
import { useTenant } from './useTenant'

export const GRAPH_REFRESH_MS = 30_000

// Only the clicked catalog row can reuse its graph, once, on the same tenant.
let selection: {
  tenant: string
  service: string
  minutes: number
  updatedAt: number
  graph: ServiceGraph
} | undefined

onSessionChanged(() => { selection = undefined })

export function selectCatalogService(service: string, minutes: number, updatedAt: number, graph: ServiceGraph) {
  selection = { tenant: useTenant().activeTenant.value, service, minutes, updatedAt, graph }
}

export function takeCatalogGraph(service: string, minutes: number) {
  const selected = selection
  selection = undefined
  if (selected && selected.tenant === useTenant().activeTenant.value && selected.service === service
    && selected.minutes === minutes && Date.now() - selected.updatedAt < GRAPH_REFRESH_MS) {
    return selected.graph
  }
}
