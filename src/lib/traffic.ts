// Peak-hour traffic model on the main road network: gravity trip distribution between 500 m zones
// and capacity-restrained assignment (Akçelik delays, method of successive averages). The bridges'
// loads emerge from routing, so closing a lane or adding residents (stage 3) re-routes traffic.
import type { BridgeLoad, Building, BuildingClass, CityProps, RoadFC, RoadProps } from '../types'
import { buildNetwork, metres as dist, otherEnd, shortestTree, type LngLat } from './network'
import { TRAFFIC } from './profiles'

export type { LngLat }

export interface RoadEdge {
  index: number
  road: RoadProps
  path: LngLat[]
  a: number // node index at path[0]
  b: number // node index at path[last]
  length: number // m
  capacity: number // vehicles/h, both directions
  freeTime: number // s
  delayJ: number // Akçelik delay parameter of the road class
}

interface Zone {
  node: number
  left: boolean // on the left bank
  trips: number // vehicle trips generated in the peak hour
  attraction: number
}

interface OriginTree {
  zone: number
  via: Int32Array // edge used to reach each node
  dests: number[] // zone indices
  cum: Float64Array // cumulative destination probabilities
}

export interface TrafficModel {
  nodes: LngLat[]
  edges: RoadEdge[]
  flow: Float64Array // peak-hour vehicles/h per edge
  bridges: BridgeLoad[]
  zones: Zone[]
  trees: OriginTree[]
  peakTrips: number
}

const ROAD: Record<RoadProps['hw'], { lanes: number; onewayLanes: number; perLane: number; kmh: number; j: number }> = {
  trunk: { lanes: 4, onewayLanes: 2, perLane: 1800, kmh: 70, j: 0.2 },
  primary: { lanes: 4, onewayLanes: 2, perLane: 1500, kmh: 50, j: 0.4 },
  secondary: { lanes: 2, onewayLanes: 2, perLane: 1200, kmh: 45, j: 0.8 },
  tertiary: { lanes: 2, onewayLanes: 1, perLane: 900, kmh: 35, j: 1.2 },
}
// Jobs per m² of floor area: what attracts trips besides homes.
export const JOBS_PER_M2: Partial<Record<BuildingClass, number>> = { commercial: 1 / 25, social: 1 / 40, industrial: 1 / 60, other: 1 / 50 }
const ZONE_M = 500
const PEAK_TRIPS_PER_RESIDENT = 0.075 // car trips in the evening peak hour
const VISITS_PER_RESIDENT = 0.3 // non-work trips end at homes too
const EXTERNAL_TRIPS = 700 // regional / through traffic per trunk entry, vehicles/h
const EXTERNAL_ATTRACTION = 6000
// OSM maps only ~340 mostly untagged buildings on the left bank, which in reality hosts the
// regional akimat, universities and new housing. This calibration adds their trip attraction
// (in jobs) so the central bridge carries a realistic evening peak.
export const LEFT_BANK_CALIBRATION = 45000
const BETA = 0.06 // per minute of travel time
const ITERATIONS = 6

const MY = 110540
const MX = 111320 * Math.cos((44.85 * Math.PI) / 180)

/**
 * Akçelik volume–delay function over a one-hour peak, seconds. Unlike BPR it builds realistic
 * queue delay once demand exceeds capacity, e.g. when a bridge loses lanes.
 * A closed carriageway (capacity 0) cannot be used at all.
 */
export function travelTime(e: RoadEdge, flow: number) {
  if (e.capacity <= 0) return Infinity
  const x = flow / e.capacity
  return e.freeTime + 900 * (x - 1 + Math.sqrt((x - 1) ** 2 + (8 * e.delayJ * x) / e.capacity))
}

/** Extra vertices every ~10 m, so vehicles can follow a bridge deck's hump. */
function densify(path: LngLat[], step = 10): LngLat[] {
  const out: LngLat[] = [path[0]]
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1], path[i]]
    const n = Math.max(1, Math.ceil(dist(a, b) / step))
    for (let k = 1; k <= n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n])
  }
  return out
}

function buildGraph(roads: RoadFC, bridges: CityProps[]) {
  const net = buildNetwork(roads.features.map((f) => ({ coordinates: f.geometry.coordinates, props: f.properties })))
  const waysOnBridge = new Map<string, number>()
  for (const f of roads.features) if (f.properties.br) waysOnBridge.set(f.properties.br, (waysOnBridge.get(f.properties.br) ?? 0) + 1)

  const edges: RoadEdge[] = net.edges.map((e) => {
    const r = e.props
    const spec = ROAD[r.hw] ?? ROAD.tertiary
    const lanes = r.ln ?? (r.ow ? spec.onewayLanes : spec.lanes)
    const bridge = r.br && bridges.find((b) => b.id === r.br)
    const capacity = bridge ? (bridge.capacity ?? 0) / waysOnBridge.get(r.br!)! : lanes * spec.perLane
    return {
      index: e.index, road: r, path: r.br ? densify(e.path) : e.path, a: e.a, b: e.b,
      length: e.length, capacity, freeTime: e.length / (spec.kmh / 3.6), delayJ: spec.j,
    }
  })
  return { nodes: net.nodes, edges, adj: net.adj }
}

type Graph = ReturnType<typeof buildGraph>
const other = otherEnd

function buildZones(g: Graph, buildings: Building[]): Zone[] {
  const cells = new Map<string, { x: number; y: number; w: number; residents: number; jobs: number; left: number }>()
  for (const b of buildings) {
    const jobs = b.floorArea * (JOBS_PER_M2[b.cls] ?? 0)
    const w = b.residents + jobs
    if (w <= 0) continue
    const [x, y] = b.c
    const k = `${Math.floor((x * MX) / ZONE_M)}:${Math.floor((y * MY) / ZONE_M)}`
    const c = cells.get(k) ?? { x: 0, y: 0, w: 0, residents: 0, jobs: 0, left: 0 }
    c.x += x * w
    c.y += y * w
    c.w += w
    c.residents += b.residents
    c.jobs += jobs
    if (b.z === 'L') c.left += w
    cells.set(k, c)
  }

  const byNode = new Map<number, Zone>()
  const add = (node: number, trips: number, attraction: number, left = false) => {
    const z = byNode.get(node) ?? { node, left, trips: 0, attraction: 0 }
    z.trips += trips
    z.attraction += attraction
    byNode.set(node, z)
  }
  for (const c of cells.values()) {
    const p: LngLat = [c.x / c.w, c.y / c.w]
    let best = 0
    for (let i = 1; i < g.nodes.length; i++) if (dist(p, g.nodes[i]) < dist(p, g.nodes[best])) best = i
    add(best, c.residents * PEAK_TRIPS_PER_RESIDENT, c.jobs + c.residents * VISITS_PER_RESIDENT, c.left > c.w / 2)
  }
  const left = [...byNode.values()].filter((z) => z.left)
  const leftTotal = left.reduce((s, z) => s + z.attraction, 0)
  // Jobs in left-bank buildings that OSM misses but ML footprints add are part of what the calibration stands in for.
  let mlLeftJobs = 0
  for (const b of buildings) if (b.src === 'ml' && b.z === 'L') mlLeftJobs += b.floorArea * (JOBS_PER_M2[b.cls] ?? 0)
  const calibration = Math.max(0, LEFT_BANK_CALIBRATION - mlLeftJobs)
  for (const z of left) z.attraction += (calibration * z.attraction) / leftTotal

  // Regional traffic enters where trunk and primary roads leave the modelled area.
  const xs = g.nodes.map((n) => n[0]), ys = g.nodes.map((n) => n[1])
  const [w, e, s, n] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  g.nodes.forEach((p, i) => {
    const edge = g.edges[g.adj[i][0]]
    const nearEdge = Math.min((p[0] - w) * MX, (e - p[0]) * MX, (p[1] - s) * MY, (n - p[1]) * MY) < 400
    if (g.adj[i].length === 1 && nearEdge && (edge.road.hw === 'trunk' || edge.road.hw === 'primary')) {
      add(i, EXTERNAL_TRIPS, EXTERNAL_ATTRACTION)
    }
  })
  return [...byNode.values()]
}

export function computeTraffic(roads: RoadFC, buildings: Building[], bridges: CityProps[]): TrafficModel {
  const g = buildGraph(roads, bridges)
  const zones = buildZones(g, buildings)
  const E = g.edges.length
  let flow = new Float64Array(E)
  let trees: OriginTree[] = []

  for (let k = 1; k <= ITERATIONS; k++) {
    const cost = new Float64Array(E)
    for (const e of g.edges) cost[e.index] = travelTime(e, flow[e.index])
    const aux = new Float64Array(E)
    const last = k === ITERATIONS
    trees = []

    zones.forEach((origin, oi) => {
      const { cost: time, via, order } = shortestTree(g, [origin.node], cost)
      const dests: number[] = []
      const weights: number[] = []
      zones.forEach((z, zi) => {
        if (zi === oi || !Number.isFinite(time[z.node])) return
        dests.push(zi)
        weights.push(z.attraction * Math.exp((-BETA * time[z.node]) / 60))
      })
      const total = weights.reduce((s, w) => s + w, 0)
      if (!total) return

      // Push each destination's trips back up the shortest-path tree to the origin.
      const load = new Float64Array(g.nodes.length)
      dests.forEach((zi, i) => (load[zones[zi].node] += (origin.trips * weights[i]) / total))
      for (let i = order.length - 1; i > 0; i--) {
        const u = order[i]
        const ei = via[u]
        if (ei < 0 || !load[u]) continue
        aux[ei] += load[u]
        load[other(g.edges[ei], u)] += load[u]
      }

      if (last) {
        const cum = new Float64Array(weights.length)
        weights.reduce((s, w, i) => (cum[i] = s + w / total), 0)
        trees.push({ zone: oi, via, dests, cum })
      }
    })
    flow = flow.map((f, i) => f + (aux[i] - f) / k)
  }

  const bridgeLoads: BridgeLoad[] = bridges.map((b) => {
    const demand = g.edges.reduce((s, e) => s + (e.road.br === b.id ? flow[e.index] : 0), 0)
    const capacity = b.capacity ?? 0
    return { id: b.id, name: b.name, demand, capacity, load: capacity ? demand / capacity : 0, closed: capacity === 0 }
  })

  return {
    nodes: g.nodes,
    edges: g.edges,
    flow,
    bridges: bridgeLoads,
    zones,
    trees,
    peakTrips: zones.reduce((s, z) => s + z.trips, 0),
  }
}

/** Volume/capacity and congested speed of an edge at a given hour. */
export function edgeState(m: TrafficModel, i: number, hour: number) {
  const e = m.edges[i]
  const flow = m.flow[i] * TRAFFIC[hour]
  const vc = e.capacity > 0 ? flow / e.capacity : 0
  const time = e.capacity > 0 ? travelTime(e, flow) : e.freeTime
  return { flow, vc, kmh: (e.length / time) * 3.6, freeKmh: (e.length / e.freeTime) * 3.6 }
}

// Passenger-car CO₂ by average speed (g/km): ~160 g/km at 50 km/h, rising steeply in stop-and-go.
const co2PerKm = (kmh: number) => 110 + 2400 / Math.max(kmh, 5)

/** Network totals for an hour: vehicle-hours, vehicle-km, CO₂ and the mean car trip duration. */
export function networkTotals(m: TrafficModel, hour: number) {
  let vehHours = 0, vehKm = 0, co2 = 0
  for (const e of m.edges) {
    const s = edgeState(m, e.index, hour)
    if (!s.flow) continue
    const km = e.length / 1000
    vehHours += (s.flow * km) / s.kmh
    vehKm += s.flow * km
    co2 += s.flow * km * co2PerKm(s.kmh)
  }
  const trips = m.peakTrips * TRAFFIC[hour]
  return { vehHours, vehKm, co2Tonnes: co2 / 1e6, avgTripMin: trips ? (vehHours * 60) / trips : 0 }
}

export interface Trip {
  path: [number, number, number][]
  timestamps: number[]
}

/** Seeded so the animation is stable between renders. */
function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const pick = (cum: ArrayLike<number>, r: number) => {
  let lo = 0, hi = cum.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (cum[mid] < r) lo = mid + 1
    else hi = mid
  }
  return lo
}

/**
 * Vehicles for the animation: OD pairs drawn from the assignment, driven along their
 * shortest paths at the hour's congested speeds. Times are seconds within a looping window;
 * trips running past its end are repeated at its start so the loop is seamless.
 */
export function sampleTrips(m: TrafficModel, hour: number, count: number, loop: number, elevate: (e: RoadEdge, p: LngLat) => number) {
  const rand = rng(hour + 1)
  const n = Math.round(count * TRAFFIC[hour])
  const tripsCum = new Float64Array(m.trees.length)
  const total = m.trees.reduce((s, t) => s + m.zones[t.zone].trips, 0)
  m.trees.reduce((s, t, i) => (tripsCum[i] = s + m.zones[t.zone].trips / total), 0)
  const speed = m.edges.map((_, i) => edgeState(m, i, hour).kmh / 3.6)

  const trips: Trip[] = []
  for (let k = 0; k < n; k++) {
    const tree = m.trees[pick(tripsCum, rand())]
    const dest = m.zones[tree.dests[pick(tree.cum, rand())]].node
    const origin = m.zones[tree.zone].node

    const route: { edge: RoadEdge; forward: boolean }[] = []
    for (let u = dest; u !== origin; ) {
      const e = m.edges[tree.via[u]]
      route.push({ edge: e, forward: e.b === u })
      u = other(e, u)
    }
    route.reverse()
    if (!route.length) continue

    let t = rand() * loop
    const path: Trip['path'] = []
    const timestamps: number[] = []
    for (const { edge, forward } of route) {
      const pts = forward ? edge.path : [...edge.path].reverse()
      pts.forEach((p, i) => {
        if (i === 0 && path.length) {
          // Shared junction vertex: keep the higher of the two roads (a bridge end sits on its abutment).
          const last = path[path.length - 1]
          last[2] = Math.max(last[2], elevate(edge, p))
          return
        }
        if (path.length) t += dist(pts[i - 1], p) / speed[edge.index]
        path.push([p[0], p[1], elevate(edge, p)])
        timestamps.push(t)
      })
    }
    trips.push({ path, timestamps })
    if (t > loop) trips.push({ path, timestamps: timestamps.map((s) => s - loop) })
  }
  return trips
}

export const ROAD_CLASS_LABEL: Record<RoadProps['hw'], string> = {
  trunk: 'Трасса',
  primary: 'Магистральная улица',
  secondary: 'Улица районного значения',
  tertiary: 'Местная улица',
}

export const roadName = (e: RoadEdge) => e.road.nm ?? `${ROAD_CLASS_LABEL[e.road.hw]} без названия`

/** Most congested roads at an hour, one entry per named road (its worst segment). */
export function busiestRoads(m: TrafficModel, hour: number, limit: number) {
  const worst = new Map<string, { edge: number; vc: number; flow: number }>()
  for (const e of m.edges) {
    if (e.road.br || !e.road.nm) continue
    const s = edgeState(m, e.index, hour)
    const cur = worst.get(e.road.nm)
    if (!cur || s.vc > cur.vc) worst.set(e.road.nm, { edge: e.index, vc: s.vc, flow: s.flow })
  }
  return [...worst.entries()]
    .map(([name, w]) => ({ name, ...w }))
    .sort((a, b) => b.vc - a.vc)
    .slice(0, limit)
}
