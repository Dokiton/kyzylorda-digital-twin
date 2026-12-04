// Street graphs shared by the traffic model and the emergency engine: lines are split into edges at
// shared vertices, and shortest-path trees are grown from one or several sources (Dijkstra).

export type LngLat = [number, number]

export interface NetEdge<P> {
  index: number
  props: P
  path: LngLat[]
  a: number // node at path[0]
  b: number // node at path[last]
  length: number // m
}

export interface Network<P> {
  nodes: LngLat[]
  edges: NetEdge<P>[]
  adj: number[][] // edge indices per node
}

const MY = 110540
const MX = 111320 * Math.cos((44.85 * Math.PI) / 180)
export const metres = (p: LngLat, q: LngLat) => Math.hypot((p[0] - q[0]) * MX, (p[1] - q[1]) * MY)
export const otherEnd = (e: { a: number; b: number }, n: number) => (e.a === n ? e.b : e.a)

export function buildNetwork<P>(lines: { coordinates: number[][]; props: P }[]): Network<P> {
  const key = (c: number[]) => `${c[0]},${c[1]}`
  const seen = new Map<string, number>()
  const ends = new Set<string>()
  for (const { coordinates: c } of lines) {
    c.forEach((p) => seen.set(key(p), (seen.get(key(p)) ?? 0) + 1))
    ends.add(key(c[0])).add(key(c[c.length - 1]))
  }
  const isNode = (k: string) => ends.has(k) || (seen.get(k) ?? 0) > 1

  const nodes: LngLat[] = []
  const nodeOf = new Map<string, number>()
  const node = (p: LngLat) => {
    const k = key(p)
    if (!nodeOf.has(k)) nodeOf.set(k, nodes.push(p) - 1)
    return nodeOf.get(k)!
  }

  const edges: NetEdge<P>[] = []
  for (const { coordinates: c, props } of lines) {
    let path: LngLat[] = [[c[0][0], c[0][1]]]
    for (let i = 1; i < c.length; i++) {
      path.push([c[i][0], c[i][1]])
      if (i < c.length - 1 && !isNode(key(c[i]))) continue
      let length = 0
      for (let j = 1; j < path.length; j++) length += metres(path[j - 1], path[j])
      edges.push({ index: edges.length, props, path, a: node(path[0]), b: node(path[path.length - 1]), length })
      path = [[c[i][0], c[i][1]]]
    }
  }

  const adj: number[][] = nodes.map(() => [])
  for (const e of edges) {
    adj[e.a].push(e.index)
    adj[e.b].push(e.index)
  }
  return { nodes, edges, adj }
}

export interface Tree {
  cost: Float64Array // to the nearest source
  via: Int32Array // edge reaching each node, -1 at sources and unreached nodes
  order: number[] // nodes in order of increasing cost
}

/** Shortest-path tree from the nearest of `sources`; an edge cost of Infinity closes the edge. */
export function shortestTree(net: { nodes: unknown[]; edges: { a: number; b: number }[]; adj: number[][] }, sources: number[], cost: ArrayLike<number>): Tree {
  const best = new Float64Array(net.nodes.length).fill(Infinity)
  const via = new Int32Array(net.nodes.length).fill(-1)
  const order: number[] = []
  const heap: [number, number][] = []
  for (const s of sources) {
    best[s] = 0
    push(heap, [0, s])
  }
  while (heap.length) {
    const [t, u] = pop(heap)
    if (t > best[u]) continue
    order.push(u)
    for (const ei of net.adj[u]) {
      const v = otherEnd(net.edges[ei], u)
      const nt = t + cost[ei]
      if (nt < best[v]) {
        best[v] = nt
        via[v] = ei
        push(heap, [nt, v])
      }
    }
  }
  return { cost: best, via, order }
}

/** Edges from a node back to the tree's source, in travel order from the node. */
export function pathToSource(net: { edges: { a: number; b: number }[] }, tree: Tree, from: number): number[] {
  const out: number[] = []
  for (let u = from; tree.via[u] >= 0; u = otherEnd(net.edges[tree.via[u]], u)) out.push(tree.via[u])
  return out
}

/** Nearest network node to a point, through a coarse grid index. */
export function nodeLocator(nodes: LngLat[], cellM = 250) {
  const cell = (p: LngLat) => [Math.floor((p[0] * MX) / cellM), Math.floor((p[1] * MY) / cellM)]
  const grid = new Map<string, number[]>()
  nodes.forEach((p, i) => {
    const k = cell(p).join(':')
    if (!grid.has(k)) grid.set(k, [])
    grid.get(k)!.push(i)
  })
  return (p: LngLat, accept: (node: number) => boolean = () => true) => {
    const [cx, cy] = cell(p)
    for (let r = 0; r < 12; r++) {
      let best = -1, bestD = Infinity
      for (let x = cx - r; x <= cx + r; x++)
        for (let y = cy - r; y <= cy + r; y++)
          for (const i of grid.get(`${x}:${y}`) ?? []) {
            const d = metres(p, nodes[i])
            if (d < bestD && accept(i)) [best, bestD] = [i, d]
          }
      if (best >= 0) return best
    }
    return -1
  }
}

function push(h: [number, number][], x: [number, number]) {
  h.push(x)
  for (let i = h.length - 1; i > 0; ) {
    const p = (i - 1) >> 1
    if (h[p][0] <= h[i][0]) break
    ;[h[p], h[i]] = [h[i], h[p]]
    i = p
  }
}

function pop(h: [number, number][]): [number, number] {
  const top = h[0]
  const last = h.pop()!
  if (h.length) {
    h[0] = last
    for (let i = 0; ; ) {
      const [l, r] = [2 * i + 1, 2 * i + 2]
      let m = i
      if (l < h.length && h[l][0] < h[m][0]) m = l
      if (r < h.length && h[r][0] < h[m][0]) m = r
      if (m === i) break
      ;[h[m], h[i]] = [h[i], h[m]]
      i = m
    }
  }
  return top
}
