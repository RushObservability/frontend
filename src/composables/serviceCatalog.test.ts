import { expect, it } from 'vitest'
import { advanceSessionGeneration } from './authSession'
import { GRAPH_REFRESH_MS, selectCatalogService, takeCatalogGraph } from './serviceCatalog'
import { useTenant } from './useTenant'

it('only hands off a fresh graph for the selected service, window, tenant and session', () => {
  const graph = { nodes: [], edges: [] }
  const select = () => selectCatalogService('orders', 60, Date.now(), graph)
  const take = () => takeCatalogGraph('orders', 60)
  select()
  expect(take()).toBe(graph)
  expect(take()).toBeUndefined()
  selectCatalogService('orders', 60, Date.now() - GRAPH_REFRESH_MS, graph)
  expect(take()).toBeUndefined()
  select()
  expect(takeCatalogGraph('orders', 30)).toBeUndefined()
  select()
  expect(takeCatalogGraph('other', 60)).toBeUndefined()
  select()
  useTenant().activeTenant.value = 'other'
  expect(take()).toBeUndefined()
  select()
  advanceSessionGeneration()
  expect(take()).toBeUndefined()
})
