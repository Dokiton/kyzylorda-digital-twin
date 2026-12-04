// Emergency engine: an incident closes a zone; people inside walk to the nearest safe assembly area,
// fire crews drive in from the nearest station. Routes run on the OSM street and path network.
// Indoor routes, stairs and fire exits need verified building plans, which the twin does not have:
// people start at the street nearest to their building, and this is stated in the UI.
import type { FeatureCollection, LineString, Point } from 'geojson'
import { buildNetwork, metres, nodeLocator, otherEnd, pathToSource, shortestTree, type LngLat, type Network, type Tree } from '../lib/network'
import { distanceToLine } from '../lib/geo'
import { AT_HOME, AT_WORK } from '../lib/profiles'
import { JOBS_PER_M2, edgeState, type TrafficModel } from '../lib/traffic'
import type { Building } from '../types'

export interface StreetProps {
  id: number
  hw: string
  car?: 1 // drivable
  steps?: 1
  nm?: string
}
export type FacilityKind = 'fire' | 'hospital' | 'clinic' | 'police' | 'ambulance' | 'assembly' | 'open_space'
export interface Facility {
  id: string
  kind: FacilityKind
  sub?: string
  nm?: string
  at: LngLat
}

export type IncidentKind = 'fire' | 'accident' | 'chemical'
export const INCIDENTS: Record<IncidentKind, { label: string; radius: number; core: number }> = {
  fire: { label: 'Пожар', radius: 150, core: 50 },
  accident: { label: 'Авария', radius: 100, core: 30 },
  chemical: { label: 'Хим. выброс', radius: 600, core: 150 },
}
export interface Incident {
  at: LngLat
  kind: IncidentKind
  radius: number // evacuation zone, m
}

export type Profile = 'walk' | 'reduced'
export const PROFILE_LABEL: Record<Profile, string> = { walk: 'Пешеходы', reduced: 'Маломобильные' }
// Walking speeds in a crowd; reduced mobility also avoids stairs and unpaved paths.
const SPEED: Record<Profile, number> = { walk: 1.2, reduced: 0.6 }
const UNPAVED = new Set(['path', 'track'])
export const ASSEMBLY_CAPACITY = 2000 // people per open space: an assumption, areas are not surveyed
const SAFE_MARGIN_M = 150 // assembly areas must lie this far beyond the zone
// Driving speeds on streets the traffic model does not cover, km/h.
const STREET_KMH: Record<string, number> = { unclassified: 35, residential: 25, living_street: 15, service: 15, track: 15 }

export interface EmergencyData {
  net: Network<StreetProps>
  facilities: Facility[]
  locate: ReturnType<typeof nodeLocator>
}

export function prepareEmergency(streets: FeatureCollection<LineString, StreetProps>, facilities: FeatureCollection<Point, Omit<Facility, 'at'>>): EmergencyData {
  const net = buildNetwork(streets.features.map((f) => ({ coordinates: f.geometry.coordinates, props: f.properties })))
  return {
    net,
    facilities: facilities.features.map((f) => ({ ...f.properties, at: f.geometry.coordinates as LngLat })),
    locate: nodeLocator(net.nodes),
  }
}

export interface EvacRoute {
  from: LngLat
  people: number
  path: LngLat[]
  minutes: number
  to: string // facility id
}
export interface ProfileResult {
  routes: EvacRoute[]
  p95Minutes: number
  unreachable: number
}
export interface DriveRoute {
  facility: Facility
  path: LngLat[]
  edges: number[]
  minutes: number
  km: number
}
export interface EmergencyResult {
  incident: Incident
  zone: LngLat[]
  core: LngLat[]
  people: number
  buildings: number
  evacuation: Record<Profile, ProfileResult>
  arrivals: Map<string, number> // people per assembly area, ordinary walkers
  assembly: Facility[]
  rescue?: DriveRoute
  alternative?: DriveRoute // best route avoiding the main one, in case it gets blocked
  hospital?: DriveRoute
}

const circle = (at: LngLat, r: number): LngLat[] => {
  const kx = 111320 * Math.cos((at[1] * Math.PI) / 180)
  return Array.from({ length: 49 }, (_, i) => {
    const t = (i / 48) * 2 * Math.PI
    return [at[0] + (r * Math.cos(t)) / kx, at[1] + (r * Math.sin(t)) / 110540]
  })
}

/** Coordinates of a route given as edges walked from `start`. */
function trace(net: Network<StreetProps>, start: number, edges: number[]): LngLat[] {
  const out: LngLat[] = [net.nodes[start]]
  let u = start
  for (const ei of edges) {
    const e = net.edges[ei]
    const pts = e.a === u ? e.path : [...e.path].reverse()
    out.push(...pts.slice(1))
    u = otherEnd(e, u)
  }
  return out
}

/** Source a node's shortest path ends at. */
const rootOf = (net: Network<StreetProps>, tree: Tree, from: number) => {
  let u = from
  while (tree.via[u] >= 0) u = otherEnd(net.edges[tree.via[u]], u)
  return u
}

export function simulateEmergency(
  d: EmergencyData,
  buildings: Building[],
  incident: Incident,
  blocked: Set<number>,
  traffic: TrafficModel,
  hour: number,
): EmergencyResult {
  const { net } = d
  const core = INCIDENTS[incident.kind].core
  const near = (p: LngLat, r: number) => metres(p, incident.at) <= r
  const inCore = net.edges.map((e) => e.path.some((p) => near(p, core)))

  // People inside the zone at this hour, grouped at the street node nearest to their building.
  const groups = new Map<number, { people: number; approach: number; at: LngLat }>()
  let people = 0, count = 0
  for (const b of buildings) {
    if (!near(b.c, incident.radius)) continue
    const n = b.residents * AT_HOME[hour] + b.floorArea * (JOBS_PER_M2[b.cls] ?? 0) * AT_WORK[hour]
    count++
    people += n
    const node = d.locate(b.c, (i) => !near(net.nodes[i], core))
    if (node < 0) continue
    const g = groups.get(node) ?? { people: 0, approach: 0, at: net.nodes[node] }
    g.people += n
    g.approach = Math.max(g.approach, metres(b.c, net.nodes[node]))
    groups.set(node, g)
  }

  // Safe assembly areas: official ones if mapped, otherwise open spaces well outside the zone.
  const official = d.facilities.filter((f) => f.kind === 'assembly')
  const candidates = official.length ? official : d.facilities.filter((f) => f.kind === 'open_space')
  const assembly = candidates.filter((f) => metres(f.at, incident.at) > incident.radius + SAFE_MARGIN_M)
  const assemblyAt = new Map<number, Facility>()
  for (const f of assembly) {
    const node = d.locate(f.at)
    if (node >= 0) assemblyAt.set(node, f)
  }

  const evacuate = (profile: Profile): { result: ProfileResult; arrivals: Map<string, number> } => {
    const cost = net.edges.map((e) => {
      if (blocked.has(e.index) || inCore[e.index]) return Infinity
      if (profile === 'reduced' && e.props.steps) return Infinity
      const rough = profile === 'reduced' && UNPAVED.has(e.props.hw) ? 2 : 1
      return (e.length * rough) / SPEED[profile]
    })
    const tree = shortestTree(net, [...assemblyAt.keys()], cost)
    const routes: EvacRoute[] = []
    const arrivals = new Map<string, number>()
    let unreachable = 0
    for (const [node, g] of groups) {
      if (!Number.isFinite(tree.cost[node])) {
        unreachable += g.people
        continue
      }
      const to = assemblyAt.get(rootOf(net, tree, node))!
      const minutes = (tree.cost[node] + g.approach / SPEED[profile]) / 60
      routes.push({ from: g.at, people: g.people, path: trace(net, node, pathToSource(net, tree, node)), minutes, to: to.id })
      arrivals.set(to.id, (arrivals.get(to.id) ?? 0) + g.people)
    }
    return { result: { routes, p95Minutes: percentile95(routes), unreachable }, arrivals }
  }
  const walk = evacuate('walk')
  const reduced = evacuate('reduced')

  // Emergency vehicles: main roads at the hour's congested speed (from the traffic model).
  const wayKmh = new Map<number, number>()
  traffic.edges.forEach((e, i) => {
    const kmh = edgeState(traffic, i, hour).kmh
    wayKmh.set(e.road.id, Math.min(wayKmh.get(e.road.id) ?? Infinity, kmh))
  })
  const driveCost = net.edges.map((e) => {
    if (!e.props.car || blocked.has(e.index)) return Infinity
    const kmh = wayKmh.get(e.props.id) ?? STREET_KMH[e.props.hw] ?? 25
    return e.length / (kmh / 3.6)
  })
  const target = d.locate(incident.at, (i) => net.adj[i].some((ei) => Number.isFinite(driveCost[ei])))
  const drive = (kinds: FacilityKind[], cost: number[]): DriveRoute | undefined => {
    const from = new Map<number, Facility>()
    for (const f of d.facilities.filter((x) => kinds.includes(x.kind))) {
      const node = d.locate(f.at, (i) => net.adj[i].some((ei) => Number.isFinite(cost[ei])))
      if (node >= 0) from.set(node, f)
    }
    if (target < 0 || !from.size) return undefined
    const tree = shortestTree(net, [...from.keys()], cost)
    if (!Number.isFinite(tree.cost[target])) return undefined
    const edges = pathToSource(net, tree, target)
    const km = edges.reduce((s, ei) => s + net.edges[ei].length, 0) / 1000
    // Traced from the incident; reversed so it runs from the station.
    const minutes = edges.reduce((s, ei) => s + driveCost[ei], 0) / 60 // real time, even when `cost` penalises edges
    return { facility: from.get(rootOf(net, tree, target))!, path: trace(net, target, edges).reverse(), edges, minutes, km }
  }
  const rescue = drive(['fire'], driveCost)
  let alternative: DriveRoute | undefined
  if (rescue) {
    const used = new Set(rescue.edges)
    alternative = drive(['fire'], driveCost.map((c, i) => (used.has(i) ? c * 20 : c)))
  }
  const hospital = drive(['hospital'], driveCost)

  return {
    incident,
    zone: circle(incident.at, incident.radius),
    core: circle(incident.at, core),
    people,
    buildings: count,
    evacuation: { walk: walk.result, reduced: reduced.result },
    arrivals: walk.arrivals,
    assembly: assembly.filter((f) => walk.arrivals.has(f.id)),
    rescue,
    alternative,
    hospital,
  }
}

function percentile95(routes: EvacRoute[]) {
  const sorted = [...routes].sort((a, b) => a.minutes - b.minutes)
  const total = sorted.reduce((s, r) => s + r.people, 0)
  let acc = 0
  for (const r of sorted) if ((acc += r.people) >= total * 0.95) return r.minutes
  return 0
}

/** The street a click lands on (within `maxM`), for blocking it. */
export function streetAt(d: EmergencyData, at: LngLat, maxM = 40): number {
  let best = -1, bestD = maxM
  for (const e of d.net.edges) {
    const dist = distanceToLine(at, e.path)
    if (dist < bestD) [best, bestD] = [e.index, dist]
  }
  return best
}
