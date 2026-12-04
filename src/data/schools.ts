// Schools of Kyzylorda, detailed after the typical Kazakh school designs (Soviet series and the
// 2000s–2010s projects): 2–3 storeys, light facade with a coloured entrance block and parapet.
// Floors come from OSM where mapped; elsewhere they are assumed from the design, and marked so.
import type { CityData } from './loadCity'
import { enrich } from '../lib/model'
import type { Building, RawBuilding } from '../types'

const NOT_A_SCHOOL = new Set(['university', 'college', 'kindergarten'])

export function isSchool(b: Pick<RawBuilding, 'b' | 'am' | 'nm'>) {
  if (b.b === 'university' || NOT_A_SCHOOL.has(b.am ?? '')) return false
  return b.b === 'school' || b.am === 'school' || /мектеп|школ|гимназ|лицей/i.test(b.nm ?? '')
}

/** Facade and accent colours of a school, picked by its OSM id so the city looks varied but stable. */
export const SCHOOL_PALETTE = [
  { facade: '#efe6d2', accent: '#c0504d' },
  { facade: '#f2ead8', accent: '#2f7fd6' },
  { facade: '#e4e9ee', accent: '#3f8a5a' },
  { facade: '#efe0c8', accent: '#d98a2b' },
]
export const schoolStyle = (id: number) => SCHOOL_PALETTE[Math.abs(id) % SCHOOL_PALETTE.length]

/** Typical storeys when OSM does not say: small buildings are 2-storey annexes or old schools. */
const typicalFloors = (b: RawBuilding) => (b.a < 900 ? 2 : 3)

export function withSchools(data: CityData): CityData {
  return {
    ...data,
    buildings: data.buildings.map((b) => {
      if (!isSchool(b) || b.lm) return b
      const known = Boolean(b.lv || b.h)
      return enrich({ ...b, am: b.am ?? 'school', sch: 1, fc: schoolStyle(b.id).facade, ...(known ? {} : { lv: typicalFloors(b), rc: 'assumed' as const }) })
    }),
  }
}

export const schoolsOf = (buildings: Building[]) => buildings.filter((b) => b.sch && b.id > 0)
