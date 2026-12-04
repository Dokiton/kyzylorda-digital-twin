// Urban metrics model. Every coefficient is a calibration assumption for the demo,
// kept in one place so the scenario engine (stage 3) can recompute from it.
import type { Bank, BridgeLoad, Building, BuildingClass, BuildingMetrics, CityKpi, GeometryStatus, RawBuilding, TypeGroup } from '../types'
import { LOAD_PEAK_FACTOR } from './profiles'

const FLOOR_M = 3.2 // generic storey, only for OpenFreeMap tile buildings (fromTileGeometry)
const SOCIAL = new Set(['school', 'kindergarten', 'hospital', 'clinic', 'university', 'college', 'public', 'government', 'civic', 'fire_station', 'sports_centre', 'mosque', 'church', 'place_of_worship', 'townhall', 'police', 'library', 'theatre'])
const COMMERCIAL = new Set(['retail', 'commercial', 'office', 'supermarket', 'hotel', 'kiosk', 'fast_food', 'cafe', 'restaurant', 'bank', 'fuel', 'marketplace', 'pharmacy'])
const INDUSTRIAL = new Set(['industrial', 'warehouse', 'hangar', 'transportation', 'service', 'manufacture'])
const AUX = new Set(['garage', 'garages', 'shed', 'roof', 'carport', 'construction'])
const APARTMENTS = new Set(['apartments', 'residential', 'dormitory'])
const HOUSE = new Set(['house', 'detached', 'semidetached_house', 'terrace', 'bungalow'])

export const CLASS_LABEL: Record<BuildingClass, string> = {
  house: 'Частный жилой дом',
  apartments: 'Многоквартирный дом',
  social: 'Социальный / общественный объект',
  commercial: 'Торговля / офисы / услуги',
  industrial: 'Промышленный / складской',
  aux: 'Хозпостройка / гараж',
  other: 'Нежилое, тип не указан',
}

export const GROUP_OF: Record<BuildingClass, TypeGroup> = {
  house: 'house', apartments: 'apartments', social: 'social',
  commercial: 'other', industrial: 'other', aux: 'other', other: 'other',
}

// Per class: default floors, average electric demand W/m² of floor area,
// potable water L/m²·day for non-residential use, irrigated share of footprint, irrigation L/m²·day,
// roof heat gain °C, roof share usable for PV.
const COEF: Record<BuildingClass, { floors: number; w: number; potable: number; irrShare: number; irr: number; roof: number; pv: number }> = {
  house: { floors: 1, w: 9, potable: 0, irrShare: 2, irr: 4, roof: 0.8, pv: 0.35 },
  apartments: { floors: 5, w: 7, potable: 0, irrShare: 1, irr: 3, roof: 0.3, pv: 0.5 },
  social: { floors: 3, w: 14, potable: 4, irrShare: 1.5, irr: 3, roof: 0.8, pv: 0.5 },
  commercial: { floors: 2, w: 22, potable: 3, irrShare: 0.3, irr: 2, roof: 1.4, pv: 0.6 },
  industrial: { floors: 2, w: 25, potable: 6, irrShare: 0.2, irr: 1, roof: 1.6, pv: 0.6 },
  aux: { floors: 1, w: 1, potable: 0, irrShare: 0, irr: 0, roof: 0.5, pv: 0.2 },
  other: { floors: 3, w: 10, potable: 2, irrShare: 0.5, irr: 2, roof: 1.0, pv: 0.45 },
}

const PERSONS_PER_HOUSE = 4.5
const M2_PER_PERSON = 22 // apartments, living area ≈ 75 % of floor area
const POTABLE_PER_PERSON = 0.17 // m³/day
const BASE_AIR_TEMP = 34 // July daytime mean, °C
// Gardens within this distance of a canal, aryk or the river can be watered from them.
export const ARYK_REACH_M = 300
// Rooftop PV: 0.2 kWp per m² of panel; ~1400 kWh/kWp·year at Kyzylorda's 300+ sunny days.
const KWP_PER_M2 = 0.2
const KWH_PER_KWP = 1400
const MIN_PV_M2 = 8

/** Scenario levers acting on every building's microclimate and water use (stage 3). */
export interface ClimateLevers {
  greening: number // 0..1: street trees, green belt along canals, shaded yards
  smartIrrigation: boolean // drip lines, soil-moisture sensors, night watering
}
export const NO_CLIMATE_LEVERS: ClimateLevers = { greening: 0, smartIrrigation: false }
// Full greening cools ordinary blocks by 1.5 °C and hotspots (≥ 38 °C) by 3 °C.
const GREEN_COOLING_C = { base: 1.5, hotspot: 1.5 }
const AC_SAVING_PER_C = 0.03 // share of electric demand saved per °C cooler (air conditioning)
const SMART_IRRIGATION_SAVING = 0.35
const GREEN_WATER_L_PER_M2 = 1.2 // extra watering of new planting, per m² of footprint per day

export function classify(b: Pick<RawBuilding, 'b' | 'am' | 'lv' | 'a'>): BuildingClass {
  const tag = b.b
  if (SOCIAL.has(tag) || (b.am && SOCIAL.has(b.am))) return 'social'
  if (APARTMENTS.has(tag)) return 'apartments'
  if (HOUSE.has(tag)) return 'house'
  if (COMMERCIAL.has(tag) || (b.am && COMMERCIAL.has(b.am))) return 'commercial'
  if (INDUSTRIAL.has(tag)) return 'industrial'
  if (AUX.has(tag) || b.a < 40) return 'aux'
  if ((b.lv ?? 0) >= 3) return 'apartments'
  if (b.a <= 400) return 'house'
  return 'other'
}

/**
 * Storeys per class: floor-to-floor height and what is added once (plinth below the first floor,
 * parapet or attic above the last). Heights end at the eaves; pitched roofs are drawn on top (LOD 3).
 * Kazakh typical practice: private houses on a ~1 m plinth, panel blocks with a technical
 * underground and an attic, public buildings with 3.3–3.6 m storeys.
 */
export const STOREY: Record<BuildingClass, { m: number; extra: number }> = {
  house: { m: 3.0, extra: 1.0 },
  aux: { m: 2.6, extra: 0.2 },
  apartments: { m: 3.0, extra: 2.2 },
  social: { m: 3.6, extra: 1.5 },
  commercial: { m: 3.6, extra: 1.2 },
  industrial: { m: 5.0, extra: 0.8 },
  other: { m: 3.3, extra: 1.0 },
}
// Assumption: a private house with a footprint this large is usually two storeys.
export const BIG_HOUSE_M2 = 250

/** Storeys and height to the eaves. Mapped storeys and heights from OSM are kept as they are. */
function storeysOf(b: RawBuilding, cls: BuildingClass): { floors: number; height: number } {
  const s = STOREY[cls]
  if (b.h) return { floors: b.lv ?? Math.max(1, Math.round((b.h - s.extra) / s.m)), height: b.h }
  const floors = b.lv ?? (cls === 'house' && b.a >= BIG_HOUSE_M2 ? 2 : COEF[cls].floors)
  return { floors, height: floors * s.m + s.extra }
}

/** Where the storeys sit on the facade: plinth height and floor-to-floor height (for LOD 3 detail). */
export function storeyLayout(b: Pick<Building, 'cls' | 'floors' | 'height'>): { plinth: number; floorH: number } {
  const s = STOREY[b.cls]
  const plinth = Math.min(1.2, s.extra * 0.55)
  return { plinth, floorH: Math.max(2.4, (b.height - s.extra) / Math.max(1, b.floors)) }
}

const clamp = (v: number, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, v))

/**
 * Footprints all come from OSM; the status describes the height and type behind the 3D shape:
 * measured or mapped storeys, rebuilt from imagery, inferred from building type, or unknown.
 */
export function geometryStatus(b: RawBuilding): GeometryStatus {
  if (b.rc) return b.rc // reconstructed from photos, or a landmark not yet in OSM
  if (b.id < 0) return 'virtual'
  if (b.h || b.lv) return 'confirmed'
  if (b.b !== 'yes' || b.am || b.nm) return 'assumed'
  return 'insufficient'
}

export function computeMetrics(b: RawBuilding, levers: ClimateLevers = NO_CLIMATE_LEVERS): BuildingMetrics {
  const cls = classify(b)
  const c = COEF[cls]
  const { floors, height } = storeysOf(b, cls)
  const floorArea = b.a * floors
  const residents =
    cls === 'house' ? PERSONS_PER_HOUSE : cls === 'apartments' ? (floorArea * 0.75) / M2_PER_PERSON : 0

  const waterCooling = 2.6 * Math.exp(-b.wd / 400)
  const bareTemp =
    BASE_AIR_TEMP + 6 * b.dn + c.roof + 0.7 * Math.min(b.a / 2000, 1) - 0.05 * Math.min(height, 30) - waterCooling
  const hotspot = clamp((bareTemp - 35) / 3, 0, 1)
  const cooling = levers.greening * (GREEN_COOLING_C.base + GREEN_COOLING_C.hotspot * hotspot)
  const heatTemp = bareTemp - cooling
  const heatIndex = clamp(((heatTemp - 31) / 8) * 100)
  const heatFactor = 1 + (heatTemp - BASE_AIR_TEMP) * 0.06

  const acSaving = cls === 'industrial' || cls === 'aux' ? 0 : AC_SAVING_PER_C * cooling
  const kw = ((floorArea * c.w) / 1000) * (1 - acSaving)
  const potable = residents * POTABLE_PER_PERSON + (floorArea * c.potable) / 1000
  const watering = c.irrShare > 0 ? b.a * (c.irrShare * c.irr * heatFactor + levers.greening * GREEN_WATER_L_PER_M2) : 0
  const technical = (watering / 1000) * (levers.smartIrrigation ? 1 - SMART_IRRIGATION_SAVING : 1)
  const waterStress = clamp(40 * (heatIndex / 100) + 45 * Math.min(b.wd / 2000, 1) + 15 * Math.min(b.dn / 0.35, 1))

  const pvArea = b.a * c.pv
  const solarKwp = pvArea >= MIN_PV_M2 ? pvArea * KWP_PER_M2 : 0

  return {
    cls, group: GROUP_OF[cls], height, floors, floorArea, residents, kw, potable, technical, heatTemp, heatIndex, waterStress, cooling,
    aryk: b.wd <= ARYK_REACH_M,
    solarKwp,
    solarMwh: (solarKwp * KWH_PER_KWP) / 1000,
    geo: geometryStatus(b),
  }
}

export const enrich = (b: RawBuilding, levers?: ClimateLevers): Building => ({ ...b, ...computeMetrics(b, levers) })

/** For OpenFreeMap tile buildings: only height and footprint are known. */
export function fromTileGeometry(id: number, height: number, area: number): Building {
  const lv = Math.max(1, Math.round(height / FLOOR_M))
  const raw: RawBuilding = { id, b: lv >= 3 ? 'apartments' : 'yes', lv, h: height, a: Math.round(area), wd: 1200, dn: 0.12, c: [0, 0] }
  // OpenFreeMap's render_height may itself be a default, so it can't count as confirmed.
  return { ...enrich(raw), geo: 'assumed' }
}

export function computeKpi(buildings: Building[], bridges: BridgeLoad[]): CityKpi {
  const byBank: CityKpi['byBank'] = {
    R: { buildings: 0, residents: 0, mw: 0, waterM3: 0 },
    L: { buildings: 0, residents: 0, mw: 0, waterM3: 0 },
  }
  let kw = 0, water = 0, residents = 0, heatSum = 0, heatW = 0
  for (const b of buildings) {
    kw += b.kw
    water += b.potable + b.technical
    residents += b.residents
    heatSum += b.heatTemp * b.a
    heatW += b.a
    if (b.z) {
      const z = byBank[b.z as Bank]
      z.buildings++
      z.residents += b.residents
      z.mw += (b.kw * LOAD_PEAK_FACTOR) / 1000
      z.waterM3 += b.potable + b.technical
    }
  }

  const capacity = bridges.reduce((s, l) => s + l.capacity, 0)
  const crossing = bridges.reduce((s, l) => s + l.demand, 0)

  return {
    bridgeLoad: capacity ? crossing / capacity : 0,
    bridges,
    gridMw: (kw * LOAD_PEAK_FACTOR) / 1000,
    waterKm3: water / 1000,
    heatTemp: heatW ? heatSum / heatW : BASE_AIR_TEMP,
    residents,
    byBank,
  }
}
