import { Graph, layout, type Point } from '@dagrejs/dagre'
import type { GraphEdge, GraphNode } from '../types'

export const nodeWidth = 232
export const nodeHeight = 86
const margin = 28
const gap = 32

type Link = Pick<GraphEdge, 'source' | 'target'>
export const linkKey = (e: Link) => JSON.stringify([e.source, e.target])

// Keep paths touching a match, without pulling in the rest of the network.
export function neighborhood(nodes: GraphNode[], edges: GraphEdge[], search: string) {
  const names = new Set(nodes.map(n => n.service_name))
  const query = search.trim().toLowerCase()
  const matches = new Set([...names].filter(s => s.toLowerCase().includes(query)))
  const visible = new Set(matches)
  const links = edges.filter(e => names.has(e.source) && names.has(e.target)
    && e.source !== e.target && (matches.has(e.source) || matches.has(e.target)))
  for (const e of links) {
    visible.add(e.source)
    visible.add(e.target)
  }
  return { names: [...visible].sort(), links, matches }
}

// Dagre reserves a point for each rate label and routes longer links past intervening services.
// Connect those points with horizontal tangents so direction stays clear at both ends.
function route(from: Point, to: Point, points: Point[], fan: boolean) {
  const dir = Math.sign(to.x - from.x)
  const port = (node: Point, near: Point, side: number) => ({
    x: node.x + side * (nodeWidth / 2 + 3),
    y: node.y + Math.max(-30, Math.min(30, (near.y - node.y) * 0.12)),
  })
  let a = port(from, points[1]!, dir)
  const end = port(to, points[points.length - 2]!, -dir)
  const via = points.slice(1, -1)
  if (fan && via.length === 1) {
    // Leave the rate on the straight part of a fan-out or fan-in.
    if (via[0]!.y === end.y) via[0] = { x: end.x - 90, y: end.y }
    else if (via[0]!.y === a.y) via[0] = { x: a.x + 90, y: a.y }
  }
  let path = `M${a.x},${a.y}`
  for (const b of [...via, end]) {
    const mid = (a.x + b.x) / 2
    path += ` C${mid},${a.y} ${mid},${b.y} ${b.x},${b.y}`
    a = b
  }
  return { path, label: via[Math.floor(via.length / 2)]! }
}

export function layoutMap(names: string[], links: Link[], narrow = false) {
  const sources = new Set(links.map(e => e.source))
  const targets = new Set(links.map(e => e.target))
  const fan = links.length > 0 && (sources.size === 1 || targets.size === 1)
  // Internal IDs keep arbitrary service names out of graphlib's identifier space.
  const ids = new Map(names.map((name, i) => [name, 's' + i]))
  const g = new Graph().setGraph({
    rankdir: 'LR', nodesep: gap, edgesep: 24, ranksep: fan && !narrow ? 320 : 88,
    marginx: margin, marginy: margin, ranker: links.length > 200 ? 'longest-path' : 'network-simplex',
  })
  const isolated: string[] = []
  for (const name of names) {
    if (sources.has(name) || targets.has(name)) g.setNode(ids.get(name)!, { width: nodeWidth, height: nodeHeight })
    else isolated.push(name)
  }
  const sorted = [...links].sort((a, b) => a.source.localeCompare(b.source) || a.target.localeCompare(b.target))
  for (const e of sorted) {
    g.setEdge(ids.get(e.source)!, ids.get(e.target)!, { width: 76, height: 24, labelpos: 'c' })
  }
  if (sorted.length) layout(g)
  const nodes = new Map<string, Point>()
  for (const [name, id] of ids) {
    if (g.hasNode(id)) nodes.set(name, g.node(id))
  }
  const paths = sorted.map(e => ({
    key: linkKey(e),
    ...route(nodes.get(e.source)!, nodes.get(e.target)!, g.edge(ids.get(e.source)!, ids.get(e.target)!).points, fan && !narrow),
  }))

  // Isolated services otherwise form one tall column that shrinks the connected map.
  const w = g.graph().width || 0
  const h = g.graph().height || 0
  const gridColumns = Math.max(1, Math.round(w / (nodeWidth + gap)), Math.ceil(Math.sqrt(isolated.length * 0.8)))
  const cols = Math.min(isolated.length, gridColumns)
  const width = Math.max(w, 2 * margin + cols * (nodeWidth + gap) - gap)
  const height = h + (cols ? 2 * margin + Math.ceil(isolated.length / cols) * (nodeHeight + gap) - gap : 0)
  isolated.forEach((name, i) => nodes.set(name, {
    x: width / 2 + (i % cols - (cols - 1) / 2) * (nodeWidth + gap),
    y: h + margin + nodeHeight / 2 + Math.floor(i / cols) * (nodeHeight + gap),
  }))
  return { nodes, paths, width, height }
}

// Scale relative to the busiest connection in the window, even while filtering.
export function flowPeriod(count: number, peak: number) {
  return 36 / (10 + 50 * Math.sqrt(count / Math.max(1, peak)))
}
