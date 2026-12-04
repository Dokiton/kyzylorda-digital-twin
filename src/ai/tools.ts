// AI City Assistant tools: the functions of the twin that Claude (or the offline parser) can call.
// Every tool changes or reads the live model and returns numbers computed by it, never made up.
import type Anthropic from '@anthropic-ai/sdk'
import { CITY_VIEW } from '../config'
import type { CityData } from '../data/loadCity'
import { substationLoad } from '../lib/energy'
import { fmt } from '../lib/format'
import { offsetM } from '../lib/geo'
import { CLASS_LABEL } from '../lib/model'
import { PEAK_HOUR, hourLabel } from '../lib/profiles'
import { busiestRoads } from '../lib/traffic'
import { VERIFICATION } from '../map/palette'
import { BRIDGES, METRICS } from '../components/ScenarioPanel'
import type { InfraTab } from '../components/InfraPanel'
import { DISTRICT_SITE, FACILITY_SPEC, PERSONS_PER_FLAT, findFreeSite, type FacilityType } from '../sim/district'
import { INCIDENTS, PROFILE_LABEL, type EmergencyResult, type IncidentKind } from '../sim/emergency'
import { BASELINE, siteContextOf, type Scenario, type TwinState } from '../sim/engine'
import type { Bank, Building, BuildingClass, ColorMode, GeometryStatus, Selection } from '../types'

type LngLat = [number, number]

const STATION: Record<string, string> = { fire: 'пожарная часть', hospital: 'больница', clinic: 'поликлиника', ambulance: 'станция скорой помощи', police: 'полиция' }

/** What the assistant may read and change in the running app. */
export interface TwinContext {
  data: CityData
  evaluate: (s: Scenario) => TwinState
  getScenario: () => Scenario
  setScenario: (s: Scenario) => void
  getSelection: () => Selection
  select: (s: Selection) => void
  getHour: () => number
  setHour: (h: number) => void
  setMode: (m: ColorMode) => void
  setInfraTab: (t: InfraTab) => void
  setLeftTab: (t: 'map' | 'whatif' | 'emergency') => void
  focus: (center: LngLat, zoom: number) => void
  runIncident: (kind: IncidentKind, at: LngLat, radius: number) => Promise<EmergencyResult>
}

/** `data` goes back to the model; `note` is a one-line Russian account shown in the chat. */
export interface ToolOutcome {
  data: unknown
  note: string
}

// --- Places -------------------------------------------------------------------------------------

const PLACES = {
  left_bank: { at: DISTRICT_SITE, bank: 'L' as Bank, label: 'Левый берег' },
  right_bank: { at: [65.515, 44.852] as LngLat, bank: 'R' as Bank, label: 'Правый берег' },
  center: { at: CITY_VIEW.center, bank: 'R' as Bank, label: 'центр города' },
  central_bridge: { at: [65.4947, 44.8247] as LngLat, bank: undefined, label: 'район Центрального моста' },
}
type PlaceKind = keyof typeof PLACES | 'selection' | 'coordinates' | 'current'
interface PlaceInput {
  kind: PlaceKind
  lng?: number
  lat?: number
}

const placeSchema = {
  type: 'object',
  description:
    'Where to act. selection = the building, area, road or object the user selected on the map; left_bank / right_bank / center / central_bridge = named parts of Kyzylorda; coordinates = lng/lat given explicitly; current = keep the place already used by the scenario.',
  properties: {
    kind: { type: 'string', enum: ['selection', 'left_bank', 'right_bank', 'center', 'central_bridge', 'coordinates', 'current'] },
    lng: { type: 'number', description: 'Longitude, only with kind=coordinates (Kyzylorda: 65.44…65.57)' },
    lat: { type: 'number', description: 'Latitude, only with kind=coordinates (Kyzylorda: 44.77…44.89)' },
  },
  required: ['kind'],
  additionalProperties: false,
} as const

function selectionPoint(s: Selection): { at: LngLat; label: string } | undefined {
  if (!s) return undefined
  if (s.kind === 'building') return { at: s.building.c, label: `выбранное здание (${s.building.nm ?? CLASS_LABEL[s.building.cls]})` }
  if (s.kind === 'area') {
    const pts = s.ring.slice(0, -1)
    const at: LngLat = [pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length]
    return { at, label: 'выделенный участок' }
  }
  if (s.kind === 'city' && s.at) return { at: s.at, label: s.feature.name }
  if (s.kind === 'city' && s.feature.label) return { at: s.feature.label, label: s.feature.name }
  if (s.kind === 'road' && s.at) return { at: s.at, label: 'выбранная улица' }
  return undefined
}

function resolvePlace(ctx: TwinContext, p: PlaceInput | undefined, fallback: LngLat): { at: LngLat; bank?: Bank; label: string } {
  const kind = p?.kind ?? 'current'
  if (kind === 'current') return { at: fallback, label: 'прежний участок сценария' }
  if (kind === 'selection') {
    const s = selectionPoint(ctx.getSelection())
    if (!s) throw new Error('На карте ничего не выбрано. Попросите пользователя выбрать здание или участок, или укажите район.')
    return s
  }
  if (kind === 'coordinates') {
    const { lng, lat } = p ?? {}
    if (typeof lng !== 'number' || typeof lat !== 'number' || lng < 65.38 || lng > 65.62 || lat < 44.74 || lat > 44.92)
      throw new Error('Координаты вне Кызылорды (долгота 65.38…65.62, широта 44.74…44.92).')
    return { at: [lng, lat], label: `точка ${lat.toFixed(4)}, ${lng.toFixed(4)}` }
  }
  const named = PLACES[kind]
  if (!named) throw new Error(`Неизвестное место: ${kind}`)
  return named
}

const distanceM = (a: LngLat, b: LngLat) => {
  const kx = 111320 * Math.cos((a[1] * Math.PI) / 180)
  return Math.hypot((a[0] - b[0]) * kx, (a[1] - b[1]) * 110540)
}

/** Nearest empty plot to the requested place, so new buildings never land on existing ones. */
function freePlot(ctx: TwinContext, state: TwinState, near: LngLat, clearM: number, bank?: Bank) {
  const site = findFreeSite(near, ctx.data.buildings.map((b) => b.c), state.traffic.nodes, siteContextOf(ctx.data.city), { clearM, bank })
  if (!site) throw new Error('Рядом с этим местом (в радиусе 4 км) нет свободного участка у дороги.')
  return { at: site, movedM: Math.round(distanceM(near, site)) }
}

// --- Reporting ----------------------------------------------------------------------------------

const round = (v: number, d = 1) => Math.round(v * 10 ** d) / 10 ** d

function metricTable(before: TwinState, after: TwinState) {
  return METRICS.map((m) => {
    const [b, a] = [m.value(before), m.value(after)]
    return { metric: m.label, unit: m.unit, before: round(b, m.digits ?? 0), after: round(a, m.digits ?? 0), change: round(a - b, m.digits ?? 1) }
  }).filter((r) => r.before !== r.after)
}

function substationReport(state: TwinState) {
  return state.energy.substations
    .map((s) => ({ name: s.name, kv: s.kv, peak_load_pct: Math.round(substationLoad(s, PEAK_HOUR.load, state.energy) * 100), capacity_mw: s.capacityMw, position: s.position }))
    .sort((a, b) => b.peak_load_pct - a.peak_load_pct)
}

/** What a scenario change did to the city: metrics, the substation feeding the site, and the bridges. */
function impact(before: TwinState, after: TwinState, site?: LngLat) {
  const subsBefore = new Map(substationReport(before).map((s) => [s.name, s.peak_load_pct]))
  const subs = substationReport(after)
  const nearest = site ? [...subs].sort((a, b) => distanceM(a.position, site) - distanceM(b.position, site))[0] : undefined
  return {
    changes: metricTable(before, after),
    bridges_peak_load_pct: after.traffic.bridges.map((b) => ({ name: b.name, before: Math.round((before.traffic.bridges.find((x) => x.id === b.id)?.load ?? 0) * 100), after: b.closed ? 'closed' : Math.round(b.load * 100) })),
    nearest_substation: nearest && { name: nearest.name, peak_load_before_pct: subsBefore.get(nearest.name), peak_load_after_pct: nearest.peak_load_pct, red_zone: nearest.peak_load_pct > 85 },
    substations_in_red_zone: subs.filter((s) => s.peak_load_pct > 85).map((s) => `${s.name}: ${s.peak_load_pct}%`),
    congested_roads_evening_peak: busiestRoads(after.traffic, PEAK_HOUR.traffic, 5).map((r) => ({ name: r.name, load_pct: Math.round(r.vc * 100) })),
    note: 'Peak hours: traffic 18:00 (morning 08:00 is ~95 % of it), power 20:00. Loads are model estimates on synthetic profiles, not utility data.',
  }
}

function describeScenario(s: Scenario) {
  const parts: string[] = []
  if (s.newResidents) parts.push(`новый ЖК на ${fmt(s.newResidents)} жителей`)
  for (const f of s.facilities) parts.push(FACILITY_SPEC[f.type].label.toLowerCase())
  if (s.closure.lanes) parts.push(`${BRIDGES.find((b) => b[0] === s.closure.bridge)?.[1] ?? s.closure.bridge} мост: закрыто ${s.closure.lanes} полос`)
  if (s.solarAdoption) parts.push(`солнце на ${Math.round(s.solarAdoption * 100)} % крыш`)
  if (s.greening || s.smartIrrigation) parts.push('озеленение и умный полив')
  return parts.length ? parts.join(', ') : 'исходное состояние города'
}

// --- Tool definitions ---------------------------------------------------------------------------

const CLASSES: BuildingClass[] = ['house', 'apartments', 'social', 'commercial', 'industrial', 'aux', 'other']
const STATUSES: GeometryStatus[] = ['confirmed', 'reconstructed', 'assumed', 'insufficient', 'virtual']
const MODES: ColorMode[] = ['realistic', 'height', 'type', 'verified', 'energy', 'solar', 'water', 'heat']

export const TOOLS: Anthropic.Beta.BetaTool[] = [
  {
    name: 'city_status',
    description:
      'Current state of the Kyzylorda twin: active scenario, KPIs, bridge loads, the most congested roads, substation loads and what the user has selected on the map. Call it first when the question depends on the current situation.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'find_buildings',
    description:
      'Find buildings by floors, height, class, bank, name or geometry status, highlight them on the 3D map and return counts and the tallest ones. Example: buildings above five floors → min_floors=6.',
    input_schema: {
      type: 'object',
      properties: {
        min_floors: { type: 'integer' },
        max_floors: { type: 'integer' },
        min_height_m: { type: 'number' },
        classes: { type: 'array', items: { type: 'string', enum: CLASSES }, description: 'house, apartments (multi-storey housing), social (schools, hospitals, public), commercial, industrial, aux (garages, sheds), other' },
        bank: { type: 'string', enum: ['L', 'R'], description: 'L = left bank of the Syr Darya, R = right bank (historic centre)' },
        name_contains: { type: 'string' },
        geometry_status: { type: 'string', enum: STATUSES },
        within_selection: { type: 'boolean', description: 'Only inside the area the user selected on the map' },
        schools_only: { type: 'boolean', description: 'Only schools (gymnasiums, lyceums, boarding schools)' },
        highlight: { type: 'boolean', description: 'Highlight the result on the map (default true)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'build_residential',
    description:
      'Add a virtual residential complex (9-storey blocks plus schools) to the scenario and recompute traffic, water, power and heat. Give flats (≈2.8 residents each) or residents. The complex is placed on the nearest empty plot to `place` next to a main road. Replaces any earlier residential complex of the scenario.',
    input_schema: {
      type: 'object',
      properties: {
        flats: { type: 'integer', description: 'Number of flats' },
        residents: { type: 'integer', description: 'Number of residents, if given instead of flats' },
        place: placeSchema,
      },
      required: ['place'],
      additionalProperties: false,
    },
  },
  {
    name: 'add_facility',
    description: 'Add a virtual school, hospital or shopping centre on the nearest empty plot to `place` and recompute the city.',
    input_schema: {
      type: 'object',
      properties: { type: { type: 'string', enum: ['school', 'hospital', 'mall'] }, place: placeSchema },
      required: ['type', 'place'],
      additionalProperties: false,
    },
  },
  {
    name: 'close_bridge',
    description:
      'Close lanes of a Syr Darya bridge (repair, accident) and re-route traffic over the network. lanes=0 reopens it. Central bridge has 4 lanes, M-32 bypass bridge 2.',
    input_schema: {
      type: 'object',
      properties: { bridge: { type: 'string', enum: ['bridge-central', 'bridge-m32'] }, lanes: { type: 'integer', minimum: 0, maximum: 4 } },
      required: ['bridge', 'lanes'],
      additionalProperties: false,
    },
  },
  {
    name: 'set_solar',
    description: 'Rooftop solar scenario: share of suitable roofs with PV (0…1) and battery storage hours per MW of PV (0…4).',
    input_schema: {
      type: 'object',
      properties: { adoption: { type: 'number', minimum: 0, maximum: 1 }, storage_hours: { type: 'number', minimum: 0, maximum: 4 } },
      required: ['adoption'],
      additionalProperties: false,
    },
  },
  {
    name: 'set_greening',
    description: 'Greening of hot blocks (0…1: trees, green belts along canals) and smart irrigation (drip, night watering).',
    input_schema: {
      type: 'object',
      properties: { greening: { type: 'number', minimum: 0, maximum: 1 }, smart_irrigation: { type: 'boolean' } },
      required: ['greening'],
      additionalProperties: false,
    },
  },
  {
    name: 'compare_with_baseline',
    description: 'Compare the current scenario with the city as it is today: every metric before and after.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'reset_scenario',
    description: 'Remove every virtual change and return the twin to the current state of the city.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'show_congestion',
    description:
      'Show road sections with potential traffic overload at a given hour on the map and list them (load = flow / capacity). Re-routing after a bridge closure is already reflected in these loads.',
    input_schema: {
      type: 'object',
      properties: { hour: { type: 'integer', minimum: 0, maximum: 23, description: 'Local hour, default 18 (evening peak); 8 = morning peak' }, limit: { type: 'integer', minimum: 1, maximum: 15 } },
      additionalProperties: false,
    },
  },
  {
    name: 'simulate_incident',
    description:
      'Emergency: close a zone around a fire, road accident or chemical release, evacuate people on foot to the nearest assembly areas (separately for people with reduced mobility) and route fire crews and ambulances. Indoor routes are not modelled: the twin has no verified building plans.',
    input_schema: {
      type: 'object',
      properties: { kind: { type: 'string', enum: ['fire', 'accident', 'chemical'] }, place: placeSchema, radius_m: { type: 'integer', minimum: 30, maximum: 2000 } },
      required: ['kind', 'place'],
      additionalProperties: false,
    },
  },
  {
    name: 'set_view',
    description: 'Change what the map shows: building colouring, hour of day, or move the camera to a place.',
    input_schema: {
      type: 'object',
      properties: {
        color_mode: { type: 'string', enum: MODES, description: 'realistic, height, type, verified (geometry status), energy, solar, water (water stress), heat (heat islands)' },
        hour: { type: 'integer', minimum: 0, maximum: 23 },
        place: placeSchema,
        zoom: { type: 'number', minimum: 11, maximum: 18 },
      },
      additionalProperties: false,
    },
  },
]

// --- Execution ----------------------------------------------------------------------------------

type Input = Record<string, unknown>
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

/** Runs tool calls against the app. Scenario states are cached, so a turn with several calls recomputes once per change. */
export function createExecutor(ctx: TwinContext) {
  const cache = new Map<string, TwinState>()
  const stateOf = (s: Scenario) => {
    const key = JSON.stringify(s)
    let st = cache.get(key)
    if (!st) {
      st = ctx.evaluate(s)
      cache.set(key, st)
      if (cache.size > 4) cache.delete(cache.keys().next().value!)
    }
    return st
  }

  /** Applies a scenario change and reports its effect. */
  const change = (next: Scenario, site?: LngLat) => {
    const before = stateOf(ctx.getScenario())
    const after = stateOf(next)
    ctx.setScenario(next)
    ctx.setLeftTab('whatif')
    return { before, after, report: impact(before, after, site) }
  }

  const handlers: Record<string, (input: Input) => ToolOutcome | Promise<ToolOutcome>> = {
    city_status: () => {
      const s = ctx.getScenario()
      const st = stateOf(s)
      const sel = selectionPoint(ctx.getSelection())
      const subs = substationReport(st)
      return {
        note: 'Прочитано состояние двойника',
        data: {
          scenario: describeScenario(s),
          hour_shown: hourLabel(ctx.getHour()),
          selection: sel ? { label: sel.label, lng: round(sel.at[0], 5), lat: round(sel.at[1], 5) } : 'nothing selected',
          residents: Math.round(st.kpi.residents),
          grid_peak_mw: round(st.kpi.gridMw),
          water_thousand_m3_day: round(st.kpi.waterKm3),
          mean_summer_surface_temp_c: round(st.kpi.heatTemp),
          bridges_peak_load_pct: st.traffic.bridges.map((b) => ({ name: b.name, load_pct: b.closed ? 'closed' : Math.round(b.load * 100) })),
          congested_roads_evening_peak: busiestRoads(st.traffic, PEAK_HOUR.traffic, 5).map((r) => ({ name: r.name, load_pct: Math.round(r.vc * 100) })),
          substations_peak_load: subs.map((x) => `${x.name} ${x.kv} кВ: ${x.peak_load_pct}%`),
          by_bank: st.kpi.byBank,
          data_note: 'Buildings and roads: OpenStreetMap. Loads: synthetic model, not utility data.',
        },
      }
    },

    find_buildings: (i) => {
      const st = stateOf(ctx.getScenario())
      const sel = ctx.getSelection()
      const inArea = i.within_selection && sel?.kind === 'area' ? new Set(sel.ids) : undefined
      if (i.within_selection && !inArea) throw new Error('Пользователь не выделил участок на карте (кнопка «▭ Участок»).')
      const name = typeof i.name_contains === 'string' ? i.name_contains.toLowerCase() : undefined
      const classes = Array.isArray(i.classes) ? new Set(i.classes as string[]) : undefined
      const found = st.buildings.filter(
        (b) =>
          (num(i.min_floors) === undefined || b.floors >= num(i.min_floors)!) &&
          (num(i.max_floors) === undefined || b.floors <= num(i.max_floors)!) &&
          (num(i.min_height_m) === undefined || b.height >= num(i.min_height_m)!) &&
          (!classes || classes.has(b.cls)) &&
          (!i.bank || b.z === i.bank) &&
          (!name || (b.nm ?? '').toLowerCase().includes(name)) &&
          (!i.geometry_status || b.geo === i.geometry_status) &&
          (!inArea || inArea.has(b.id)) &&
          (!i.schools_only || b.sch === 1),
      )
      if (found.length && i.highlight !== false) highlight(ctx, found)
      const byClass: Record<string, number> = {}
      const byStatus: Record<string, number> = {}
      for (const b of found) {
        byClass[CLASS_LABEL[b.cls]] = (byClass[CLASS_LABEL[b.cls]] ?? 0) + 1
        byStatus[VERIFICATION[b.geo].label] = (byStatus[VERIFICATION[b.geo].label] ?? 0) + 1
      }
      const tallest = [...found].sort((a, b) => b.height - a.height).slice(0, 8)
      return {
        note: `Найдено зданий: ${fmt(found.length)}${found.length && i.highlight !== false ? ' — подсвечены на карте' : ''}`,
        data: {
          count: found.length,
          residents: Math.round(found.reduce((s, b) => s + b.residents, 0)),
          by_class: byClass,
          by_geometry_status: byStatus,
          tallest: tallest.map((b) => ({ name: b.nm ?? CLASS_LABEL[b.cls], floors: b.floors, height_m: round(b.height), geometry: VERIFICATION[b.geo].label, bank: b.z })),
          note: 'Floors come from OSM where mapped; elsewhere they are estimated by building type (see geometry status).',
        },
      }
    },

    build_residential: (i) => {
      const flats = num(i.flats)
      const residents = Math.round(num(i.residents) ?? (flats ? flats * PERSONS_PER_FLAT : 0))
      if (residents < 50 || residents > 60000) throw new Error('Укажите от 20 до 20 000 квартир (50…60 000 жителей).')
      const s = ctx.getScenario()
      const place = resolvePlace(ctx, i.place as PlaceInput, s.districtSite)
      const plot = freePlot(ctx, stateOf(s), place.at, 200, place.bank)
      const { report } = change({ ...s, newResidents: residents, districtSite: plot.at }, plot.at)
      ctx.focus(plot.at, 14.6)
      ctx.setInfraTab('energy')
      return {
        note: `Добавлен ЖК: ${fmt(residents)} жителей${flats ? ` (${fmt(flats)} кв.)` : ''}, ${place.label}`,
        data: { residents, flats: flats ?? Math.round(residents / PERSONS_PER_FLAT), placed_at: { lng: round(plot.at[0], 5), lat: round(plot.at[1], 5) }, moved_from_requested_place_m: plot.movedM, requested_place: place.label, impact: report },
      }
    },

    add_facility: (i) => {
      const type = i.type as FacilityType
      if (!FACILITY_SPEC[type]) throw new Error(`Неизвестный тип объекта: ${String(i.type)}`)
      const s = ctx.getScenario()
      const place = resolvePlace(ctx, i.place as PlaceInput, s.districtSite)
      const plot = freePlot(ctx, stateOf(s), place.at, 60, place.bank)
      const { report } = change({ ...s, facilities: [...s.facilities, { type, at: plot.at }] }, plot.at)
      ctx.focus(plot.at, 15.5)
      return {
        note: `Добавлен объект: ${FACILITY_SPEC[type].label}, ${place.label}`,
        data: { facility: FACILITY_SPEC[type].label, floors: FACILITY_SPEC[type].levels, placed_at: { lng: round(plot.at[0], 5), lat: round(plot.at[1], 5) }, moved_from_requested_place_m: plot.movedM, impact: report },
      }
    },

    close_bridge: (i) => {
      const spec = BRIDGES.find((b) => b[0] === i.bridge)
      if (!spec) throw new Error('Мост: bridge-central или bridge-m32.')
      const lanes = clamp(Math.round(num(i.lanes) ?? spec[2]), 0, spec[2])
      const s = ctx.getScenario()
      const { report } = change({ ...s, closure: { bridge: spec[0], lanes } })
      ctx.setInfraTab('traffic')
      ctx.setHour(PEAK_HOUR.traffic)
      ctx.focus([65.4947, 44.8247], 13.6)
      return {
        note: lanes ? `${spec[1]} мост: закрыто ${lanes} из ${spec[2]} полос` : `${spec[1]} мост открыт`,
        data: { bridge: spec[1], lanes_closed: lanes, lanes_total: spec[2], impact: report },
      }
    },

    set_solar: (i) => {
      const s = ctx.getScenario()
      const adoption = clamp(num(i.adoption) ?? 0.3, 0, 1)
      const storageHours = clamp(num(i.storage_hours) ?? s.storageHours, 0, 4)
      const { after, report } = change({ ...s, solarAdoption: adoption, storageHours })
      ctx.setInfraTab('energy')
      ctx.setMode('solar')
      return {
        note: `Солнце на ${Math.round(adoption * 100)} % пригодных крыш, накопители ${storageHours} ч`,
        data: { installed_mwp: round(after.energy.installedMwp), storage_mwh: round(after.energy.storageMwh), annual_pv_gwh: round(after.energy.solarGwh * adoption), impact: report },
      }
    },

    set_greening: (i) => {
      const s = ctx.getScenario()
      const greening = clamp(num(i.greening) ?? 1, 0, 1)
      const smart = typeof i.smart_irrigation === 'boolean' ? i.smart_irrigation : s.smartIrrigation
      const { report } = change({ ...s, greening, smartIrrigation: smart })
      ctx.setInfraTab('water')
      ctx.setMode('heat')
      return { note: `Озеленение ${Math.round(greening * 100)} %, умный полив ${smart ? 'вкл.' : 'выкл.'}`, data: { impact: report } }
    },

    compare_with_baseline: () => {
      const s = ctx.getScenario()
      const base = stateOf(BASELINE)
      const now = stateOf(s)
      ctx.setLeftTab('whatif')
      return { note: 'Сравнение «до / после»', data: { scenario: describeScenario(s), metrics: metricTable(base, now), details: impact(base, now) } }
    },

    reset_scenario: () => {
      ctx.setScenario(BASELINE)
      ctx.select(null)
      return { note: 'Сценарий сброшен', data: { scenario: describeScenario(BASELINE) } }
    },

    show_congestion: (i) => {
      const hour = clamp(Math.round(num(i.hour) ?? PEAK_HOUR.traffic), 0, 23)
      const st = stateOf(ctx.getScenario())
      const roads = busiestRoads(st.traffic, hour, clamp(Math.round(num(i.limit) ?? 8), 1, 15))
      ctx.setHour(hour)
      ctx.setInfraTab('traffic')
      if (roads[0]) {
        const path = st.traffic.edges[roads[0].edge].path
        ctx.select({ kind: 'road', edge: roads[0].edge, at: path[Math.floor(path.length / 2)] })
      }
      const overloaded = roads.filter((r) => r.vc >= 0.85)
      return {
        note: `Перегруженных участков в ${hourLabel(hour)}: ${overloaded.length} (самый загруженный выделен)`,
        data: {
          hour: hourLabel(hour),
          roads: roads.map((r) => ({ name: r.name, load_pct: Math.round(r.vc * 100), flow_veh_h: Math.round(r.flow), status: r.vc >= 1 ? 'congested' : r.vc >= 0.85 ? 'near capacity' : 'ok' })),
          bridges: st.traffic.bridges.map((b) => ({ name: b.name, load_pct: b.closed ? 'closed' : Math.round(b.load * 100) })),
          note: 'Loads from a peak-hour assignment model on OSM main roads; not measured counts.',
        },
      }
    },

    simulate_incident: async (i) => {
      const kind = i.kind as IncidentKind
      if (!INCIDENTS[kind]) throw new Error('Тип ЧС: fire, accident или chemical.')
      const place = resolvePlace(ctx, i.place as PlaceInput, CITY_VIEW.center)
      const radius = clamp(Math.round(num(i.radius_m) ?? INCIDENTS[kind].radius), 30, 2000)
      const r = await ctx.runIncident(kind, place.at, radius)
      ctx.setLeftTab('emergency')
      ctx.focus(place.at, 15.2)
      const drive = (d?: EmergencyResult['rescue']) => d && { from: d.facility.nm ?? STATION[d.facility.kind] ?? d.facility.kind, minutes: round(d.minutes), km: round(d.km) }
      return {
        note: `ЧС «${INCIDENTS[kind].label}», ${place.label}: в зоне ${fmt(r.people)} чел.`,
        data: {
          incident: INCIDENTS[kind].label,
          place: place.label,
          radius_m: radius,
          people_in_zone: Math.round(r.people),
          buildings_in_zone: r.buildings,
          evacuation: Object.fromEntries(
            (Object.keys(r.evacuation) as (keyof typeof r.evacuation)[]).map((p) => [PROFILE_LABEL[p], { p95_minutes: round(r.evacuation[p].p95Minutes), without_route: Math.round(r.evacuation[p].unreachable) }]),
          ),
          assembly_areas: r.assembly.slice(0, 5).map((f) => f.nm ?? f.sub ?? f.kind),
          fire_crew: drive(r.rescue),
          alternative_route: drive(r.alternative),
          nearest_hospital: drive(r.hospital),
          limits: 'Routes start at the street nearest each building: indoor stairs and exits need verified building plans, which the twin does not have.',
        },
      }
    },

    set_view: (i) => {
      const done: string[] = []
      if (typeof i.color_mode === 'string' && MODES.includes(i.color_mode as ColorMode)) {
        ctx.setMode(i.color_mode as ColorMode)
        done.push(`раскраска «${i.color_mode}»`)
      }
      const hour = num(i.hour)
      if (hour !== undefined) {
        ctx.setHour(clamp(Math.round(hour), 0, 23))
        done.push(`время ${hourLabel(clamp(Math.round(hour), 0, 23))}`)
      }
      if (i.place) {
        const place = resolvePlace(ctx, i.place as PlaceInput, CITY_VIEW.center)
        ctx.focus(place.at, num(i.zoom) ?? 15)
        done.push(`камера: ${place.label}`)
      }
      return { note: done.length ? `Вид: ${done.join(', ')}` : 'Вид не изменён', data: { done } }
    },
  }

  return async function execute(name: string, input: unknown): Promise<ToolOutcome> {
    const handler = handlers[name]
    if (!handler) throw new Error(`Неизвестный инструмент ${name}`)
    return handler((input ?? {}) as Input)
  }
}

/** Selects the buildings on the map as an area and flies the camera over them. */
function highlight(ctx: TwinContext, found: Building[]) {
  const xs = found.map((b) => b.c[0]), ys = found.map((b) => b.c[1])
  const [w, e, s, n] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  const sw = offsetM([w, s], -60, -60), ne = offsetM([e, n], 60, 60)
  const ring: LngLat[] = [sw, [ne[0], sw[1]], ne, [sw[0], ne[1]], sw]
  ctx.select({ kind: 'area', ids: found.map((b) => b.id), ring })
  const span = Math.max(distanceM([w, s], [e, s]), distanceM([w, s], [w, n]), 200)
  ctx.focus([(w + e) / 2, (s + n) / 2], clamp(15.8 - Math.log2(span / 400), 12, 16.5))
}

