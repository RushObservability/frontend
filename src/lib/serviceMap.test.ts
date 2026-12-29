import { describe, expect, it } from 'vitest'
import type { GraphEdge, GraphNode } from '../types'
import { flowPeriod, layoutMap, neighborhood, nodeHeight, nodeWidth } from './serviceMap'

const node = (service_name: string): GraphNode => ({
  service_name, request_count: 20, error_count: 0, p50_ms: 1, p95_ms: 3, p99_ms: 6, avg_duration_ms: 2,
})
const edge = (source: string, target: string): GraphEdge => ({
  source, target, request_count: 10, error_count: 0, avg_duration_ms: 2,
})

describe('service map', () => {
  it('keeps matched services and their direct neighbors without inventing missing nodes', () => {
    const nodes = ['gateway', 'payments', 'bank', 'cache'].map(node)
    const edges = [edge('gateway', 'payments'), edge('payments', 'bank'), edge('bank', 'cache'), edge('payments', 'missing')]
    const result = neighborhood(nodes, edges, ' PAY ')
    expect(result.names).toEqual(['bank', 'gateway', 'payments'])
    expect(result.links).toEqual(edges.slice(0, 2))
    expect(neighborhood(nodes, edges, 'unknown').names).toEqual([])
  })

  it('maintains placement across polling order, including reciprocal calls and isolated services', () => {
    const nodes = ['api', 'payments', 'worker', 'db', '__proto__', 'toString', 'a:b', 'jobs'].map(node)
    const edges = [edge('api', 'payments'), edge('api', 'worker'), edge('worker', 'payments'),
      edge('payments', 'worker'), edge('payments', 'db'), edge('__proto__', 'toString')]
    const build = () => {
      const { names, links } = neighborhood(nodes, edges, '')
      return layoutMap(names, links)
    }
    const map = build()
    nodes.reverse()
    edges.reverse()
    expect(build()).toEqual(map)
    expect(map.paths).toHaveLength(edges.length)
    expect(new Set(map.paths.map(e => e.path)).size).toBe(edges.length)
    expect(map.nodes.size).toBe(nodes.length)
    for (const [name, a] of map.nodes) {
      expect(a.x).toBeGreaterThanOrEqual(nodeWidth / 2)
      expect(a.x + nodeWidth / 2).toBeLessThanOrEqual(map.width)
      expect(a.y + nodeHeight / 2).toBeLessThanOrEqual(map.height)
      for (const [other, b] of map.nodes) {
        if (name !== other) expect(Math.abs(a.x - b.x) >= nodeWidth || Math.abs(a.y - b.y) >= nodeHeight).toBe(true)
      }
      for (const { label } of map.paths) {
        expect(Math.abs(a.x - label.x) >= nodeWidth / 2 + 38 || Math.abs(a.y - label.y) >= nodeHeight / 2 + 12).toBe(true)
      }
    }
  })

  it('aligns peer services and reserves a separate lane for rates', () => {
    const map = layoutMap(['api', 'orders', 'users'], [edge('api', 'orders'), edge('api', 'users')])
    const api = map.nodes.get('api')!
    const orders = map.nodes.get('orders')!
    expect(api.x).toBeLessThan(orders.x)
    expect(orders.x).toBe(map.nodes.get('users')!.x)
    for (const { label } of map.paths) {
      expect(label.x).toBeGreaterThan(api.x + nodeWidth / 2 + 38)
      expect(label.x).toBeLessThan(orders.x - nodeWidth / 2 - 38)
    }
    expect(flowPeriod(100, 100)).toBeLessThan(flowPeriod(5, 100))
  })
})
