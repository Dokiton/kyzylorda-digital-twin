// What-if engine: a small reactive dependency graph. Each node declares the scenario levers and
// upstream nodes it reads; on evaluate() only nodes whose inputs changed are recomputed, and the
// change cascades downstream (new homes → traffic on the bridges, grid peak, water, heat → KPIs).
import type { LineString, Polygon } from 'geojson'
import { inRing } from '../lib/geo'
import type { CityData } from '../data/loadCity'
import { computeEnergy, peakOf, type EnergyModel } from '../lib/energy'
import { computeKpi, enrich } from '../lib/model'
import { computeTraffic, networkTotals, type TrafficModel } from '../lib/traffic'
import { computeWater, type WaterModel } from '../lib/water'
import { PEAK_HOUR } from '../lib/profiles'
import type { Building, CityFC, CityKpi, CityProps, DistrictFeature } from '../types'
import { createdLandmarks } from '../data/landmarks'
import { DISTRICT_SITE, districtBuildings, facilityBuildings, type PlannedFacility, type SiteContext } from './district'

export interface Scenario {
  newResidents: number // scenario 1: new residential district
  districtSite: [number, number] // its plot (default: empty land on the left bank)
  facilities: PlannedFacility[] // new schools, hospitals, shopping centres
  closure: { bridge: string; lanes: number } // scenario 2: lanes closed for repair
  solarAdoption: number // scenario 3: 0..1 of the rooftop potential
  storageHours: number
  greening: number // scenario 4: 0..1
  smartIrrigation: boolean
}

export const BASELINE: Scenario = {
  newResidents: 0,
  districtSite: DISTRICT_SITE,
  facilities: [],
  closure: { bridge: 'bridge-central', lanes: 0 },
  solarAdoption: 0,
  storageHours: 0,
  greening: 0,
  smartIrrigation: false,
}

export interface TwinState {
  district: DistrictFeature[] // footprints of the scenario's new buildings
  stock: Building[] // OSM buildings + scenario district, without climate levers
  buildings: Building[] // the same with greening and irrigation applied
  traffic: TrafficModel
  totals: ReturnType<typeof networkTotals>
  energy: EnergyModel
  water: WaterModel
  kpi: CityKpi
}

export type NodeId = keyof TwinState
type Lever = keyof Scenario

interface NodeDef<K extends NodeId> {
  levers: Lever[]
  deps: NodeId[]
  run: (s: Scenario, state: TwinState) => TwinState[K]
}

export const NODE_LABEL: Record<NodeId, string> = {
  district: 'Новые объекты',
  stock: 'Застройка',
  buildings: 'Микроклимат',
  traffic: 'Транспорт',
  totals: 'Время и CO₂',
  energy: 'Энергосеть',
  water: 'Вода и жара',
  kpi: 'KPI города',
}

export interface Evaluation {
  state: TwinState
  recomputed: { id: NodeId; ms: number }[]
}

/** The river and the two banks: what placing a new building needs to know about the city. */
export function siteContextOf(city: CityFC): SiteContext {
  const river = (city.features.find((f) => f.properties.kind === 'river')?.geometry as LineString).coordinates
  const banks = city.features.filter((f) => f.properties.kind === 'zone')
  return {
    river,
    bankOf: (p) => {
      const zone = banks.find((f) => inRing(p, (f.geometry as Polygon).coordinates[0]))
      return zone ? (zone.properties.id === 'left-bank' ? 'L' : 'R') : undefined
    },
  }
}

export function createEngine(data: CityData) {
  const bridges = data.city.features.filter((f) => f.properties.kind === 'bridge').map((f) => f.properties)
  const site = siteContextOf(data.city)

  // Listed in topological order.
  const nodes: { [K in NodeId]: NodeDef<K> } = {
    district: {
      levers: ['newResidents', 'districtSite', 'facilities'],
      deps: [],
      run: (s) => [...districtBuildings(s.newResidents, s.districtSite, site), ...facilityBuildings(s.facilities, site), ...createdLandmarks(site)],
    },
    stock: {
      levers: [],
      deps: ['district'],
      run: (_, t) => [...data.buildings, ...t.district.map((f) => enrich(f.properties))],
    },
    buildings: {
      levers: ['greening', 'smartIrrigation'],
      deps: ['stock'],
      run: (s, t) => (!s.greening && !s.smartIrrigation ? t.stock : t.stock.map((b) => enrich(b, s))),
    },
    // Trips depend on residents and jobs only, which the climate levers leave unchanged.
    traffic: {
      levers: ['closure'],
      deps: ['stock'],
      run: (s, t) => computeTraffic(data.roads, t.stock, withClosure(bridges, s.closure)),
    },
    totals: { levers: [], deps: ['traffic'], run: (_, t) => networkTotals(t.traffic, PEAK_HOUR.traffic) },
    energy: {
      levers: ['solarAdoption', 'storageHours'],
      deps: ['buildings'],
      run: (s, t) => computeEnergy(t.buildings, data.city, { adoption: s.solarAdoption, storageHours: s.storageHours }),
    },
    water: { levers: [], deps: ['buildings'], run: (_, t) => computeWater(t.buildings) },
    kpi: {
      levers: [],
      deps: ['buildings', 'traffic', 'energy'],
      // The grid KPI is what the grid and the CHP must cover, after rooftop PV and batteries.
      run: (_, t) => ({ ...computeKpi(t.buildings, t.traffic.bridges), gridMw: peakOf(t.energy.net) }),
    },
  }

  const state = {} as TwinState
  const version = {} as Record<NodeId, number>
  const seen = {} as Record<NodeId, string>

  return function evaluate(s: Scenario): Evaluation {
    const recomputed: Evaluation['recomputed'] = []
    for (const id of Object.keys(nodes) as NodeId[]) {
      const node = nodes[id] as NodeDef<NodeId>
      const key = JSON.stringify([node.levers.map((l) => s[l]), node.deps.map((d) => version[d])])
      if (seen[id] === key) continue
      const t0 = performance.now()
      ;(state as Record<NodeId, unknown>)[id] = node.run(s, state)
      seen[id] = key
      version[id] = (version[id] ?? 0) + 1
      recomputed.push({ id, ms: performance.now() - t0 })
    }
    return { state: { ...state }, recomputed }
  }
}

function withClosure(bridges: CityProps[], closure: Scenario['closure']): CityProps[] {
  return bridges.map((b) => {
    if (b.id !== closure.bridge || !closure.lanes || !b.lanes) return b
    const open = Math.max(0, b.lanes - closure.lanes)
    return { ...b, lanes: open, capacity: ((b.capacity ?? 0) * open) / b.lanes }
  })
}
