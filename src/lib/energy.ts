import type { Point } from 'geojson'
import type { Building, CityFC } from '../types'
import { LOAD, LOAD_PEAK_FACTOR, SOLAR } from './profiles'

// Transformer capacity available to the city, MW (two units, power factor 0.9). Demo assumption.
const CAPACITY_MW: Record<number, number> = { 110: 72, 220: 180 }
const STORAGE_EFFICIENCY = 0.9 // battery round trip

/** Scenario levers for rooftop PV (stage 3). */
export interface SolarLevers {
  adoption: number // 0..1 share of the technical rooftop potential actually installed
  storageHours: number // battery energy per installed MW of PV, MWh/MW
}
export const NO_SOLAR: SolarLevers = { adoption: 0, storageHours: 0 }

export interface SubstationLoad {
  id: string
  name: string
  kv: number
  position: [number, number]
  capacityMw: number
  peakMw: number
  solarMwp: number // rooftop potential in its supply area
  buildings: number
  residents: number
}

/** MW for each hour of the day. */
type Day = number[]

export interface EnergyModel {
  substations: SubstationLoad[]
  peakMw: number
  annualGwh: number
  solarMwp: number // technical potential
  solarGwh: number
  solarRoofs: number
  levers: SolarLevers
  installedMwp: number
  storageMwh: number
  demand: Day
  pv: Day
  storage: Day // + charging, − discharging
  net: Day // what the grid and the CHP must supply (negative: rooftop surplus)
}

export function computeEnergy(buildings: Building[], city: CityFC, levers: SolarLevers = NO_SOLAR): EnergyModel {
  const substations: SubstationLoad[] = city.features
    .filter((f) => f.properties.kind === 'substation')
    .map((f) => {
      const kv = f.properties.kv ?? 110
      return {
        id: f.properties.id, name: f.properties.name, kv, position: (f.geometry as Point).coordinates as [number, number],
        capacityMw: CAPACITY_MW[kv] ?? 72, peakMw: 0, solarMwp: 0, buildings: 0, residents: 0,
      }
    })

  let kw = 0, kwp = 0, mwh = 0, roofs = 0
  const kx = Math.cos((44.85 * Math.PI) / 180)
  for (const b of buildings) {
    kw += b.kw
    kwp += b.solarKwp
    mwh += b.solarMwh
    if (b.solarKwp > 0) roofs++
    // Each building is fed by the nearest substation.
    const [x, y] = b.c
    let best = substations[0], bestD = Infinity
    for (const s of substations) {
      const d = ((s.position[0] - x) * kx) ** 2 + (s.position[1] - y) ** 2
      if (d < bestD) [best, bestD] = [s, d]
    }
    if (!best) continue
    best.peakMw += (b.kw * LOAD_PEAK_FACTOR) / 1000
    best.solarMwp += b.solarKwp / 1000
    best.buildings++
    best.residents += b.residents
  }

  const peakMw = (kw * LOAD_PEAK_FACTOR) / 1000
  const solarMwp = kwp / 1000
  const installedMwp = solarMwp * levers.adoption
  const storageMwh = installedMwp * levers.storageHours
  const demand = LOAD.map((f) => peakMw * f)
  const pv = SOLAR.map((f) => installedMwp * f)
  const storage = dispatchStorage(demand, pv, storageMwh)

  return {
    substations,
    peakMw,
    annualGwh: (kw * 8760) / 1e6,
    solarMwp,
    solarGwh: mwh / 1000,
    solarRoofs: roofs,
    levers,
    installedMwp,
    storageMwh,
    demand,
    pv,
    storage,
    net: demand.map((d, h) => d - pv[h] + storage[h]),
  }
}

/**
 * Batteries charge from rooftop PV during the day and discharge after sunset,
 * shaving the highest evening hours down to a common level.
 */
function dispatchStorage(demand: Day, pv: Day, capacityMwh: number): Day {
  const out = demand.map(() => 0)
  const sunny = pv.reduce((s, p) => s + p, 0)
  const stored = Math.min(capacityMwh, sunny)
  if (stored <= 0) return out
  pv.forEach((p, h) => (out[h] = (p / sunny) * stored))

  // Discharge once the panels cover under a quarter of demand: evening, night, early morning.
  const dark = demand.map((_, h) => h).filter((h) => pv[h] < 0.25 * demand[h])
  const shave = (level: number) => dark.reduce((s, h) => s + Math.max(0, demand[h] - level), 0)
  const available = stored * STORAGE_EFFICIENCY
  let [lo, hi] = [0, Math.max(...dark.map((h) => demand[h]))]
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2
    if (shave(mid) > available) lo = mid
    else hi = mid
  }
  for (const h of dark) out[h] -= Math.max(0, demand[h] - hi)
  return out
}

/** Substation loading at an hour, net of the PV and batteries installed in its supply area. */
export function substationLoad(s: SubstationLoad, hour: number, m: EnergyModel) {
  const share = m.solarMwp ? s.solarMwp / m.solarMwp : 0
  const pv = s.solarMwp * m.levers.adoption * SOLAR[hour]
  return (s.peakMw * LOAD[hour] - pv + m.storage[hour] * share) / s.capacityMw
}

export const peakOf = (day: Day) => Math.max(...day)
export const dailyMwh = (day: Day) => day.reduce((s, v) => s + Math.max(0, v), 0)
