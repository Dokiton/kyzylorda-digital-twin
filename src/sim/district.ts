import type { Position } from 'geojson'
import { distanceToLine, offsetM } from '../lib/geo.js'
import type { Bank, DistrictFeature, RawBuilding } from '../types.js'

// Default plot for a new residential district: empty land on the left bank next to a main road,
// ~2 km from the central bridge (chosen from OSM: no buildings within 600 m, river 1.8 km away).
export const DISTRICT_SITE: [number, number] = [65.465, 44.8185]
export const DISTRICT_NAME = 'Новый ЖК (сценарий)'
export const PERSONS_PER_FLAT = 2.8

// 9-storey slabs 60 × 14 m in rows 50 m apart; one school (3 storeys, 60 × 40 m) per 7 500 residents.
const SLAB = { w: 60, d: 14, levels: 9, gapX: 30, gapY: 36 }
const PER_ROW = 6
const RESIDENTS_PER_SLAB = (SLAB.w * SLAB.d * SLAB.levels * 0.75) / 22 // matches the model's 22 m² per person

/** Single public buildings a scenario can add. */
export const FACILITY_SPEC = {
  school: { label: 'Школа', b: 'school', am: 'school', w: 60, d: 40, levels: 3 },
  hospital: { label: 'Больница', b: 'hospital', am: 'hospital', w: 80, d: 50, levels: 5 },
  mall: { label: 'Торговый центр', b: 'retail', am: 'marketplace', w: 120, d: 80, levels: 2 },
} as const
export type FacilityType = keyof typeof FACILITY_SPEC
export interface PlannedFacility {
  type: FacilityType
  at: [number, number]
}

export interface SiteContext {
  river: Position[]
  bankOf: (p: Position) => Bank | undefined
}

const rect = (sw: Position, w: number, d: number): Position[] => {
  const [a, b, c, d2] = [sw, offsetM(sw, w, 0), offsetM(sw, w, d), offsetM(sw, 0, d)]
  return [a, b, c, d2, a]
}

function building(id: number, sw: Position, w: number, d: number, props: Pick<RawBuilding, 'b' | 'lv' | 'nm' | 'am'>, ctx: SiteContext): DistrictFeature {
  const ring = rect(sw, w, d)
  const c = offsetM(sw, w / 2, d / 2)
  return {
    type: 'Feature',
    id,
    geometry: { type: 'Polygon', coordinates: [ring] },
    properties: { id, ...props, a: w * d, z: ctx.bankOf(c), wd: Math.round(distanceToLine(c, ctx.river)), dn: 0.24, c },
  }
}

/** Buildings of a new district around `site`; ids are negative so they never collide with OSM ways. */
export function districtBuildings(residents: number, site: [number, number], ctx: SiteContext): DistrictFeature[] {
  if (residents <= 0) return []
  const slabs = Math.ceil(residents / RESIDENTS_PER_SLAB)
  const schools = Math.max(1, Math.round(residents / 7500))
  const lots = slabs + schools
  const rows = Math.ceil(lots / PER_ROW)
  const width = PER_ROW * SLAB.w + (PER_ROW - 1) * SLAB.gapX
  const origin = offsetM(site, -width / 2, -(rows * (SLAB.d + SLAB.gapY)) / 2)

  return Array.from({ length: lots }, (_, i) => {
    const [row, col] = [Math.floor(i / PER_ROW), i % PER_ROW]
    const sw = offsetM(origin, col * (SLAB.w + SLAB.gapX), row * (SLAB.d + SLAB.gapY))
    // Schools take the middle of every few rows.
    const school = i % Math.ceil(lots / schools) === Math.floor(PER_ROW / 2)
    const s = school ? FACILITY_SPEC.school : { ...SLAB, b: 'apartments', am: undefined }
    return building(-(i + 1), sw, s.w, s.d, { b: s.b, lv: s.levels, am: s.am, nm: school ? 'Школа нового ЖК (сценарий)' : DISTRICT_NAME }, ctx)
  })
}

const FACILITY_IDS = -100000
/** District housing has ids -1…-99 999, single facilities from -100 000 down. */
export const isDistrictHousing = (id: number) => id < 0 && id > FACILITY_IDS

/** Single facilities (school, hospital, shopping centre) added by a scenario. */
export function facilityBuildings(planned: PlannedFacility[], ctx: SiteContext): DistrictFeature[] {
  return planned.map((f, i) => {
    const s = FACILITY_SPEC[f.type]
    const sw = offsetM(f.at, -s.w / 2, -s.d / 2)
    return building(FACILITY_IDS - i, sw, s.w, s.d, { b: s.b, lv: s.levels, am: s.am, nm: `${s.label} (сценарий)` }, ctx)
  })
}

/** Plot boundary drawn on the map while the scenario is active. */
export function districtOutline(features: DistrictFeature[]): Position[] {
  const pts = features.flatMap((f) => f.geometry.coordinates[0])
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1])
  const pad = 40
  const sw = offsetM([Math.min(...xs), Math.min(...ys)], -pad, -pad)
  const ne = offsetM([Math.max(...xs), Math.max(...ys)], pad, pad)
  return [sw, [ne[0], sw[1]], ne, [sw[0], ne[1]], sw]
}

const MY = 110540
const MX = 111320 * Math.cos((44.85 * Math.PI) / 180)

/**
 * Nearest empty plot to `near`: no existing building within `clearM`, a main road within 350 m,
 * at least 250 m from the river, optionally on a given bank. Returns undefined if none within 4 km.
 */
export function findFreeSite(
  near: [number, number],
  occupied: [number, number][],
  roadNodes: [number, number][],
  ctx: SiteContext,
  opts: { clearM: number; bank?: Bank; accept?: (p: [number, number]) => boolean },
): [number, number] | undefined {
  const CELL = 100
  const key = (p: Position) => `${Math.floor((p[0] * MX) / CELL)}:${Math.floor((p[1] * MY) / CELL)}`
  const built = new Set(occupied.map(key))
  const roads = new Set(roadNodes.map((p) => `${Math.floor((p[0] * MX) / 350)}:${Math.floor((p[1] * MY) / 350)}`))
  const clear = (p: Position) => {
    const r = Math.ceil(opts.clearM / CELL)
    const [cx, cy] = key(p).split(':').map(Number)
    for (let x = cx - r; x <= cx + r; x++) for (let y = cy - r; y <= cy + r; y++) if (built.has(`${x}:${y}`)) return false
    return true
  }
  const nearRoad = (p: Position) => {
    const [cx, cy] = [Math.floor((p[0] * MX) / 350), Math.floor((p[1] * MY) / 350)]
    for (let x = cx - 1; x <= cx + 1; x++) for (let y = cy - 1; y <= cy + 1; y++) if (roads.has(`${x}:${y}`)) return true
    return false
  }
  // Rings of candidates spreading out from `near`, 100 m apart.
  for (let ring = 0; ring <= 40; ring++)
    for (let i = -ring; i <= ring; i++)
      for (const [dx, dy] of [[i, -ring], [i, ring], [-ring, i], [ring, i]]) {
        const p = offsetM(near, dx * 100, dy * 100)
        if (opts.bank && ctx.bankOf(p) !== opts.bank) continue
        if (clear(p) && nearRoad(p) && distanceToLine(p, ctx.river) > 250 && (!opts.accept || opts.accept(p))) return p
      }
  return undefined
}
