// Layout and engineering model of the AI City Planner. Deterministic: the same brief and site always
// give the same plan, and every quantity is computed from the drawn geometry and the norms in norms.ts.
// Runs on the server (job pipeline) and in the browser (estimate recalculation after rate edits).
import { offsetM } from '../lib/geo.js'
import { ASSUMED, CONTINGENCY_PCT, DESIGN_PCT, INTENSITY, LOGISTICS_PCT, NORMS, PERSONS_PER_FLAT, RATES, VARIANTS, type VariantSpec } from './norms.js'
import type { Brief, EstimateLine, LngLat, Metric, PlanFeature, ResearchedRate, SiteContext, Trust, Variant, VariantId } from './types.js'

const Q = 140 // quarter side, m
const STREET = 20 // right of way between quarters, m

interface Rect {
  x: number
  y: number
  w: number
  d: number
  floors: number
  retail?: boolean
}

// Building patterns inside one residential quarter (quarter-local metres, origin at its SW corner).
const PATTERN: Record<VariantId, { buildings: Rect[]; parking: Omit<Rect, 'floors'>[]; green: Omit<Rect, 'floors'>[]; underground?: Omit<Rect, 'floors'> }> = {
  economy: {
    buildings: [
      { x: 10, y: 12, w: 60, d: 13, floors: 9 },
      { x: 75, y: 12, w: 55, d: 13, floors: 9 },
      { x: 10, y: 112, w: 60, d: 13, floors: 9 },
      { x: 75, y: 112, w: 55, d: 13, floors: 9 },
    ],
    parking: [{ x: 10, y: 38, w: 120, d: 22 }],
    green: [{ x: 10, y: 66, w: 120, d: 38 }],
  },
  standard: {
    buildings: [
      { x: 8, y: 8, w: 60, d: 14, floors: 7, retail: true },
      { x: 72, y: 8, w: 60, d: 14, floors: 7, retail: true },
      { x: 8, y: 118, w: 60, d: 14, floors: 9, retail: true },
      { x: 72, y: 118, w: 60, d: 14, floors: 9, retail: true },
      { x: 8, y: 26, w: 14, d: 44, floors: 8 },
      { x: 8, y: 72, w: 14, d: 44, floors: 8 },
      { x: 118, y: 26, w: 14, d: 44, floors: 8 },
      { x: 118, y: 72, w: 14, d: 44, floors: 8 },
    ],
    parking: [],
    green: [{ x: 26, y: 26, w: 88, d: 88 }],
  },
  premium: {
    buildings: [
      { x: 12, y: 12, w: 32, d: 16, floors: 6, retail: true },
      { x: 54, y: 12, w: 32, d: 16, floors: 6, retail: true },
      { x: 96, y: 12, w: 32, d: 16, floors: 5, retail: true },
      { x: 12, y: 112, w: 32, d: 16, floors: 6 },
      { x: 96, y: 112, w: 32, d: 16, floors: 6 },
      { x: 58, y: 56, w: 24, d: 24, floors: 12 },
    ],
    parking: [],
    green: [{ x: 12, y: 34, w: 116, d: 72 }],
    underground: { x: 20, y: 36, w: 100, d: 68 },
  },
}

const gfaOf = (r: Rect) => r.w * r.d * r.floors

type QuarterKind = 'res' | 'social' | 'park'

/** Lay quarters in a near-square grid with the social quarter in the middle. */
function arrange(kinds: QuarterKind[]) {
  const cols = Math.ceil(Math.sqrt(kinds.length))
  const rows = Math.ceil(kinds.length / cols)
  const cells = Array.from({ length: rows * cols }, (_, i) => [i % cols, Math.floor(i / cols)] as [number, number])
  // Centre-out order so the social quarter takes the most central cell.
  const mid = [(cols - 1) / 2, (rows - 1) / 2]
  cells.sort((a, b) => Math.hypot(a[0] - mid[0], a[1] - mid[1]) - Math.hypot(b[0] - mid[0], b[1] - mid[1]))
  const order = [...kinds].sort((a, b) => (a === 'social' ? -1 : b === 'social' ? 1 : a === 'park' ? -1 : b === 'park' ? 1 : 0))
  return { cols, rows, placed: order.map((k, i) => ({ kind: k, col: cells[i][0], row: cells[i][1] })) }
}

/** Residential pieces needed for a variant: whole quarters plus the first buildings of one more. */
function residentialFill(spec: VariantSpec, id: VariantId, residents: number) {
  const gross = (residents * spec.netPerResident) / spec.efficiency
  const per = PATTERN[id].buildings.map(gfaOf)
  const perQuarter = per.reduce((a, b) => a + b, 0)
  const full = Math.floor(gross / perQuarter)
  let rest = gross - full * perQuarter
  let extra = 0
  while (rest > 0 && extra < per.length) rest -= per[extra++]
  return { gross, quarters: full + (extra ? 1 : 0), lastCount: extra || per.length }
}

export interface Needs {
  residents: number
  flats: number
  schoolPlaces: number
  kindergartenPlaces: number
  newSchool: boolean
}

export function needsOf(brief: Brief, site: SiteContext): Needs {
  const residents = Math.max(50, Math.round(brief.residents))
  const schoolPlaces = Math.ceil((residents * NORMS.schoolPerK.value) / 1000)
  const nearSchool = site.schools.some((s) => s.distanceM <= NORMS.schoolWithinM)
  return {
    residents,
    flats: Math.round(residents / PERSONS_PER_FLAT),
    schoolPlaces,
    kindergartenPlaces: Math.ceil((residents * NORMS.kindergartenPerK.value) / 1000),
    // A small district next to an existing school sends pupils there; otherwise it gets its own.
    newSchool: !nearSchool || schoolPlaces >= 300,
  }
}

/** Grid size of the largest variant, to search for a plot big enough for any of them. */
export function footprintM(residents: number): number {
  let max = 0
  for (const id of ['economy', 'standard', 'premium'] as VariantId[]) {
    const q = residentialFill(VARIANTS[id], id, residents).quarters + 1 + (id === 'economy' ? 0 : 1)
    const cols = Math.ceil(Math.sqrt(q))
    max = Math.max(max, cols * (Q + STREET) + STREET)
  }
  return max
}

const lenM = (line: LngLat[]) => {
  let s = 0
  for (let i = 1; i < line.length; i++) {
    const kx = 111320 * Math.cos((line[i][1] * Math.PI) / 180)
    s += Math.hypot((line[i][0] - line[i - 1][0]) * kx, (line[i][1] - line[i - 1][1]) * 110540)
  }
  return s
}

const round = (v: number, step = 1) => Math.round(v / step) * step

export function buildVariant(id: VariantId, brief: Brief, site: SiteContext, research?: ResearchedRate[], overrides?: Record<string, number>): Variant {
  const spec = VARIANTS[id]
  const needs = needsOf(brief, site)
  const fill = residentialFill(spec, id, needs.residents)
  const kinds: QuarterKind[] = [...Array(fill.quarters).fill('res'), 'social']
  // Courtyards rarely cover the green norm in denser variants: add a park quarter if they fall short.
  const courtyardGreen = PATTERN[id].green.reduce((a, g) => a + g.w * g.d, 0) * fill.quarters
  if (courtyardGreen < needs.residents * spec.greenPerResident * 0.8 || id !== 'economy') kinds.push('park')
  const { cols, rows, placed } = arrange(kinds)

  const width = cols * (Q + STREET) + STREET
  const height = rows * (Q + STREET) + STREET
  const origin = offsetM(site.center, -width / 2, -height / 2) // SW corner of the grid
  const at = (x: number, y: number): LngLat => offsetM(origin, x, y)
  const rect = (x: number, y: number, w: number, d: number): LngLat[][] => [[at(x, y), at(x + w, y), at(x + w, y + d), at(x, y + d), at(x, y)]]

  const features: PlanFeature[] = []
  let n = 0
  const add = (geometry: PlanFeature['geometry'], properties: PlanFeature['properties']) => features.push({ type: 'Feature', id: `${id}-${n++}`, geometry, properties })

  add({ type: 'Polygon', coordinates: rect(0, 0, width, height) }, { kind: 'site', name: 'Граница участка', areaM2: round(width * height, 100) })

  // --- Quarters -------------------------------------------------------------------------------
  let resGfa = 0, nonResGfa = 0, flatsLeft = needs.flats, residentsLeft = needs.residents
  let parkingSurface = 0, parkingUnder = 0, greenArea = 0, schoolPlaces = 0, kgPlaces = 0
  const resQuarters = placed.filter((p) => p.kind === 'res')
  const totalResGfa = resQuarters.reduce((a, _, i) => a + PATTERN[id].buildings.slice(0, i === resQuarters.length - 1 ? fill.lastCount : undefined).reduce((s, r) => s + gfaOf(r), 0), 0)
  let resIndex = 0
  let socialCentre: LngLat = site.center

  for (const q of placed) {
    const ox = STREET + q.col * (Q + STREET)
    const oy = STREET + q.row * (Q + STREET)
    if (q.kind === 'res') {
      const p = PATTERN[id]
      const last = resIndex === resQuarters.length - 1
      const blds = p.buildings.slice(0, last ? fill.lastCount : undefined)
      resIndex++
      for (const b of blds) {
        const gfa = gfaOf(b)
        const share = gfa / totalResGfa
        const flats = Math.min(flatsLeft, Math.max(1, Math.round(needs.flats * share)))
        const people = Math.min(residentsLeft, Math.round(needs.residents * share))
        flatsLeft -= flats
        residentsLeft -= people
        resGfa += gfa
        add({ type: 'Polygon', coordinates: rect(ox + b.x, oy + b.y, b.w, b.d) }, {
          kind: 'residential', name: `Жилой дом, ${b.floors} эт.`, floors: b.floors, height: b.floors * 3 + (b.retail && spec.retailGround ? 1.5 : 0.6),
          gfa, flats, residents: people, retailGround: Boolean(b.retail && spec.retailGround),
        })
      }
      for (const g of p.green) {
        greenArea += g.w * g.d
        add({ type: 'Polygon', coordinates: rect(ox + g.x, oy + g.y, g.w, g.d) }, { kind: 'park', name: id === 'economy' ? 'Двор, детская площадка' : 'Двор без машин', areaM2: g.w * g.d })
      }
      for (const pk of p.parking) {
        const places = Math.floor((pk.w * pk.d) / NORMS.spaceM2)
        parkingSurface += places
        add({ type: 'Polygon', coordinates: rect(ox + pk.x, oy + pk.y, pk.w, pk.d) }, { kind: 'parking', name: 'Открытая парковка', places, areaM2: pk.w * pk.d })
      }
      if (p.underground) {
        const u = p.underground
        const places = Math.floor((u.w * u.d) / 30)
        parkingUnder += places
        add({ type: 'Polygon', coordinates: rect(ox + u.x, oy + u.y, u.w, u.d) }, { kind: 'parking', name: 'Подземный паркинг под двором', places, areaM2: u.w * u.d, note: 'под землёй' })
      }
    } else if (q.kind === 'social') {
      socialCentre = at(ox + Q / 2, oy + Q / 2)
      // Kindergarten
      const kgFloors = 2
      const kgFoot = Math.max(600, (needs.kindergartenPlaces * NORMS.kindergartenGfaPerPlace) / kgFloors)
      const kgW = Math.min(60, Math.sqrt(kgFoot * 1.6)), kgD = kgFoot / kgW
      kgPlaces = needs.kindergartenPlaces
      nonResGfa += kgFoot * kgFloors
      add({ type: 'Polygon', coordinates: rect(ox + 8, oy + 8, kgW, kgD) }, { kind: 'kindergarten', name: `Детский сад на ${kgPlaces} мест`, floors: kgFloors, height: 7.5, gfa: round(kgFoot * kgFloors), places: kgPlaces })
      add({ type: 'Polygon', coordinates: rect(ox + 8, oy + 12 + kgD, kgW, Math.max(20, 62 - kgD)) }, { kind: 'park', name: 'Участок детского сада', areaM2: round(kgW * Math.max(20, 62 - kgD)) })
      if (needs.newSchool) {
        const scFloors = 3
        const foot = (needs.schoolPlaces * NORMS.schoolGfaPerPlace) / scFloors
        const w = Math.min(64, Math.max(30, Math.sqrt(foot * 2))), d = Math.max(14, foot / w)
        schoolPlaces = needs.schoolPlaces
        nonResGfa += foot * scFloors
        add({ type: 'Polygon', coordinates: rect(ox + Q - 8 - w, oy + 8, w, d) }, { kind: 'school', name: `Школа на ${schoolPlaces} мест`, floors: scFloors, height: 12, gfa: round(foot * scFloors), places: schoolPlaces })
        add({ type: 'Polygon', coordinates: rect(ox + Q - 8 - w, oy + 14 + d, w, Math.max(24, 60 - d)) }, { kind: 'park', name: 'Школьный стадион', areaM2: round(w * Math.max(24, 60 - d)) })
      }
      if (!spec.retailGround) {
        const shopGfa = Math.max(400, needs.residents * 0.3)
        nonResGfa += shopGfa
        add({ type: 'Polygon', coordinates: rect(ox + 8, oy + Q - 38, 40, shopGfa / 40) }, { kind: 'shop', name: 'Магазин шаговой доступности', floors: 1, height: 5, gfa: round(shopGfa) })
      }
      if (spec.extraSocial) {
        nonResGfa += 30 * 20 * 3
        add({ type: 'Polygon', coordinates: rect(ox + 56, oy + Q - 30, 30, 20) }, { kind: 'clinic', name: 'Амбулатория семейного врача', floors: 3, height: 11, gfa: 1800 })
      }
      const lot = Math.floor((40 * 24) / NORMS.spaceM2)
      parkingSurface += lot
      add({ type: 'Polygon', coordinates: rect(ox + Q - 48, oy + Q - 32, 40, 24) }, { kind: 'parking', name: 'Гостевая парковка у соцобъектов', places: lot, areaM2: 960 })
    } else {
      greenArea += Q * Q
      add({ type: 'Polygon', coordinates: rect(ox, oy, Q, Q) }, { kind: 'park', name: spec.extraSocial ? 'Парк со спортплощадкой' : 'Сквер', areaM2: Q * Q })
    }
  }

  // --- Streets: every grid line, the middle one a main street ------------------------------------
  const vx = Array.from({ length: cols + 1 }, (_, i) => STREET / 2 + i * (Q + STREET))
  const hy = Array.from({ length: rows + 1 }, (_, i) => STREET / 2 + i * (Q + STREET))
  const mainV = Math.floor(cols / 2), mainH = Math.floor(rows / 2)
  const streets: LngLat[][] = []
  let roadArea = 0
  const street = (line: LngLat[], main: boolean, name: string) => {
    const carriage = main ? NORMS.roadCarriage.main : NORMS.roadCarriage.local
    const l = lenM(line)
    roadArea += l * carriage
    streets.push(line)
    add({ type: 'LineString', coordinates: line }, { kind: 'road', name, lanes: main ? 4 : 2, widthM: carriage, lengthM: round(l) })
  }
  vx.forEach((x, i) => street([at(x, STREET / 2), at(x, height - STREET / 2)], i === mainV, i === mainV ? 'Главная улица района' : 'Жилая улица'))
  hy.forEach((y, i) => street([at(STREET / 2, y), at(width - STREET / 2, y)], i === mainH, i === mainH ? 'Бульвар' : 'Жилая улица'))
  for (const x of vx) for (const y of hy) add({ type: 'Point', coordinates: at(x, y) }, { kind: 'intersection', name: 'Перекрёсток' })

  // Entry road to the nearest existing street (real OSM road), along the main street axis.
  const gate = closestGate(site, vx.map((x) => at(x, STREET / 2)).concat(vx.map((x) => at(x, height - STREET / 2)), hy.map((y) => at(STREET / 2, y)), hy.map((y) => at(width - STREET / 2, y))))
  if (site.nearestRoad && gate) {
    const line: LngLat[] = [gate, site.nearestRoad.at]
    const l = lenM(line)
    roadArea += l * NORMS.roadCarriage.main
    add({ type: 'LineString', coordinates: line }, {
      kind: 'road', name: `Выезд на ${site.nearestRoad.name ?? 'существующую улицу'}`, lanes: 4, widthM: NORMS.roadCarriage.main, lengthM: round(l), connection: true,
      note: 'Трасса проведена по прямой до ближайшей улицы OSM; точное примыкание определяет проект.',
    })
  }

  // Bus stops on the main street, both directions, and the link to the nearest existing stop.
  const stopA = at(vx[mainV] + 6, hy[mainH] + Q / 2), stopB = at(vx[mainV] - 6, hy[mainH] - Q / 2 + 10)
  add({ type: 'Point', coordinates: stopA }, { kind: 'stop', name: 'Остановка «Новый микрорайон»' })
  add({ type: 'Point', coordinates: stopB }, { kind: 'stop', name: 'Остановка «Новый микрорайон» (обратно)' })
  const busTo = site.busStops[0]?.at ?? site.nearestRoad?.at
  if (busTo && gate) add({ type: 'LineString', coordinates: [stopA, at(vx[mainV], hy[mainH]), gate, busTo] }, { kind: 'bus_route', name: site.busStops[0] ? 'Продление маршрута от ближайшей остановки' : 'Маршрут до ближайшей магистрали', connection: true })

  // --- Utility networks along streets, plus connections to sources ------------------------------
  const nets = { net_water: 4, net_hot: 5, net_heat: 6, net_power: -4, net_sewer: -6 } as const
  const netLen: Record<keyof typeof nets, number> = { net_water: 0, net_hot: 0, net_heat: 0, net_power: 0, net_sewer: 0 }
  const NET_NAME = { net_water: 'Водопровод', net_hot: 'Горячее водоснабжение', net_heat: 'Теплосеть', net_power: 'Кабельная сеть 10/0,4 кВ', net_sewer: 'Канализация' }
  for (const [kind, off] of Object.entries(nets) as [keyof typeof nets, number][]) {
    vx.forEach((x) => {
      const line = [at(x + off, STREET / 2), at(x + off, height - STREET / 2)]
      netLen[kind] += lenM(line)
      add({ type: 'LineString', coordinates: line }, { kind, name: NET_NAME[kind] })
    })
    hy.forEach((y) => {
      const line = [at(STREET / 2, y + off), at(width - STREET / 2, y + off)]
      netLen[kind] += lenM(line)
      add({ type: 'LineString', coordinates: line }, { kind, name: NET_NAME[kind] })
    })
  }

  // Loads
  const totalGfa = resGfa + nonResGfa
  const waterM3 = (needs.residents * spec.waterLpd) / 1000
  const hotM3 = waterM3 * NORMS.hotShare.value
  const powerKw = needs.flats * spec.kwPerFlat + nonResGfa * NORMS.nonResKwM2 + (parkingUnder ? parkingUnder * 0.5 : 0)
  // Heating at design temperature + hot water: daily heat (ΔT 50 K) spread over 24 h, × 2.4 hourly peak factor.
  const heatKw = (totalGfa * spec.heatWm2) / 1000 + ((hotM3 * 1000 * 4.19 * 50) / 86400) * 2.4
  const heatGcal = heatKw / 1163
  const transformers = Math.max(1, Math.ceil(powerKw / NORMS.transformerKw))

  const chpNear = site.chp && site.chp.distanceM <= NORMS.chpMaxM
  const connect = (kind: keyof typeof nets, to: LngLat | undefined, name: string, note: string) => {
    if (!to || !gate) return
    const line = [gate, to]
    netLen[kind] += lenM(line)
    add({ type: 'LineString', coordinates: line }, { kind, name, connection: true, lengthM: round(lenM(line)), note })
  }
  const tu = 'Трасса условная (по прямой); фактическую точку подключения задают технические условия поставщика.'
  connect('net_water', site.nearestRoad?.at, 'Подключение к городскому водопроводу', `Магистраль принята вдоль ближайшей улицы — не подтверждено. ${tu}`)
  connect('net_sewer', site.nearestRoad?.at, 'Подключение к городской канализации', `Коллектор принят вдоль ближайшей улицы — не подтверждено. ${tu}`)
  connect('net_power', site.substation?.at, `Питающие линии 10 кВ от ${site.substation?.name ?? 'подстанции'}`, `Подстанция взята из OSM. ${tu}`)
  if (chpNear) {
    connect('net_heat', site.chp?.at, 'Тепломагистраль от ТЭЦ', `ТЭЦ в ${round(site.chp!.distanceM, 10)} м. ${tu}`)
    connect('net_hot', site.chp?.at, 'ГВС от ТЭЦ', tu)
  } else {
    const b = offsetM(socialCentre, 30, -40)
    add({ type: 'Polygon', coordinates: [[offsetM(b, -9, -6), offsetM(b, 9, -6), offsetM(b, 9, 6), offsetM(b, -9, 6), offsetM(b, -9, -6)]] }, {
      kind: 'boiler', name: `Блочно-модульная котельная ${round(heatKw / 1000, 0.1)} МВт`, floors: 1, height: 6,
      note: `ТЭЦ ${site.chp ? `в ${(site.chp.distanceM / 1000).toFixed(1)} км` : 'не найдена'} — дальше ${NORMS.chpMaxM / 1000} км, поэтому принята местная котельная (допущение).`,
    })
  }
  // Package substations next to the main street.
  for (let i = 0; i < transformers; i++) add({ type: 'Point', coordinates: at(vx[mainV] - 12, STREET + 10 + i * 30) }, { kind: 'net_power', name: 'КТП 2×1000 кВА', note: 'трансформаторная подстанция' })

  // --- Transport --------------------------------------------------------------------------------
  const tripsDay = needs.residents * NORMS.tripsPerResident.value
  const peakTrips = tripsDay * NORMS.peakHourShare.value
  const carsPeak = (peakTrips * spec.carShare) / NORMS.carOccupancy
  const ptPeak = peakTrips * spec.ptShare
  const busesPeak = Math.max(1, Math.ceil(ptPeak / NORMS.busCapacity))
  const gateCapacity = 2 * NORMS.laneCapacity // one direction of a 4-lane entry
  const parkingNeed = Math.ceil(needs.flats * spec.carsPerFlat)
  // Open parking along streets covers what quarters lack (the remainder of the norm).
  const streetSpaces = Math.max(0, parkingNeed - parkingSurface - parkingUnder)
  if (streetSpaces > 0) parkingSurface += streetSpaces

  const m = (label: string, value: number, unit: string, trust: Trust, basis: string): Metric => ({ label, value, unit, trust, basis })
  const siteHa = (width * height) / 10000
  const metrics: Record<string, Metric> = {
    residents: m('Жители', needs.residents, 'чел.', 'calculated', 'Из запроса'),
    flats: m('Квартиры', needs.flats, 'шт', 'calculated', `${PERSONS_PER_FLAT} чел. на квартиру`),
    resGfa: m('Жилая площадь (общая)', round(resGfa, 10), 'м²', 'calculated', `${spec.netPerResident} м² на жителя, коэффициент ${spec.efficiency}`),
    nonResGfa: m('Соцобъекты и торговля', round(nonResGfa, 10), 'м²', 'calculated', 'Школа, детсад, магазин, амбулатория — по нормам мест'),
    buildings: m('Здания', features.filter((f) => ['residential', 'school', 'kindergarten', 'shop', 'clinic', 'boiler'].includes(f.properties.kind)).length, 'шт', 'calculated', 'Из планировки'),
    siteHa: m('Площадь участка', round(siteHa, 0.1), 'га', 'calculated', 'Габарит сетки кварталов'),
    density: m('Плотность населения', round(needs.residents / siteHa), 'чел./га', 'calculated', 'Жители / площадь участка'),
    greenPerResident: m('Озеленение на жителя', round(greenArea / needs.residents, 0.1), 'м²', 'calculated', `Норматив варианта ${spec.greenPerResident} м²`),
    schoolPlaces: m('Мест в школе', schoolPlaces, 'мест', schoolPlaces ? 'calculated' : 'assumption', schoolPlaces ? NORMS.schoolPerK.basis : `Нужно ${needs.schoolPlaces} мест — школа в радиусе ${NORMS.schoolWithinM} м (OSM), проверить её загрузку`),
    kindergartenPlaces: m('Мест в детсаду', kgPlaces, 'мест', 'calculated', NORMS.kindergartenPerK.basis),
    parkingNeed: m('Машино-мест по норме', parkingNeed, 'шт', 'assumption', `${spec.carsPerFlat} машины на квартиру — допущение варианта`),
    parkingProvided: m('Машино-мест в проекте', parkingSurface + parkingUnder, 'шт', 'calculated', `открытых ${parkingSurface}, подземных ${parkingUnder}${streetSpaces ? `, из них ${streetSpaces} вдоль улиц` : ''}`),
    water: m('Холодная + горячая вода', round(waterM3, 0.1), 'м³/сут', 'calculated', `${spec.waterLpd} л/чел./сут — ориентир СП РК 4.01-101`),
    hot: m('в т.ч. горячая вода', round(hotM3, 0.1), 'м³/сут', 'calculated', NORMS.hotShare.basis),
    sewer: m('Водоотведение', round(waterM3, 0.1), 'м³/сут', 'calculated', 'Равно водопотреблению'),
    power: m('Электрическая нагрузка', round(powerKw), 'кВт', 'calculated', `${spec.kwPerFlat} кВт на квартиру с учётом одновременности, ${NORMS.nonResKwM2} кВт/м² соцобъектов`),
    transformers: m('Трансформаторные подстанции', transformers, 'шт', 'calculated', `КТП 2×1000 кВА на ~${NORMS.transformerKw} кВт`),
    heat: m('Тепловая нагрузка', round(heatGcal, 0.01), 'Гкал/ч', 'calculated', `${spec.heatWm2} Вт/м² отопления + ГВС; t = −25 °C`),
    heatSource: m(chpNear ? 'Источник тепла: ТЭЦ' : 'Источник тепла: котельная', chpNear ? round(site.chp!.distanceM) : round(heatKw), chpNear ? 'м до ТЭЦ' : 'кВт', 'assumption', chpNear ? 'Подключение к ТЭЦ требует ТУ теплоснабжающей организации' : `ТЭЦ дальше ${NORMS.chpMaxM / 1000} км`),
    roadKm: m('Улицы', round((streets.reduce((a, s) => a + lenM(s), 0)) / 1000, 0.01), 'км', 'calculated', 'По планировке'),
    waterKm: m('Водопровод', round(netLen.net_water / 1000, 0.01), 'км', 'calculated', 'Вдоль улиц + подключение'),
    hotKm: m('ГВС', round(netLen.net_hot / 1000, 0.01), 'км', 'calculated', 'Вдоль улиц + подключение'),
    heatKm: m('Теплосеть', round(netLen.net_heat / 1000, 0.01), 'км', 'calculated', 'Вдоль улиц + подключение'),
    powerKm: m('Кабельные линии', round(netLen.net_power / 1000, 0.01), 'км', 'calculated', 'Вдоль улиц + питающие линии от подстанции'),
    sewerKm: m('Канализация', round(netLen.net_sewer / 1000, 0.01), 'км', 'calculated', 'Вдоль улиц + подключение'),
    tripsDay: m('Поездок в сутки', round(tripsDay), 'поездок', 'calculated', NORMS.tripsPerResident.basis),
    carsPeak: m('Автомобилей в час пик', round(carsPeak), 'авт./ч', 'calculated', `${Math.round(spec.carShare * 100)} % поездок на авто, ${NORMS.carOccupancy} чел. в машине; ${NORMS.peakHourShare.basis}`),
    gateLoad: m('Загрузка выезда в час пик', round((carsPeak / gateCapacity) * 100), '%', 'calculated', `Ёмкость выезда ${gateCapacity} авт./ч в одном направлении`),
    ptPeak: m('Пассажиров ОТ в час пик', round(ptPeak), 'пасс./ч', 'calculated', `${Math.round(spec.ptShare * 100)} % поездок на автобусе`),
    buses: m('Рейсов автобуса в час пик', busesPeak, 'рейсов/ч', 'calculated', `Вместимость ${NORMS.busCapacity} пасс. на рейс; интервал ${Math.round(60 / busesPeak)} мин`),
  }

  const quantities: Quantities = {
    resGfa, nonResGfa, roadArea, parkingSurface, parkingUnder, greenArea, transformers,
    water: netLen.net_water, hot: netLen.net_hot, heat: netLen.net_heat, power: netLen.net_power, sewer: netLen.net_sewer,
    boilerKw: chpNear ? 0 : heatKw,
    shopGfa: features.filter((f) => f.properties.kind === 'shop').reduce((a, f) => a + (f.properties.gfa ?? 0), 0),
  }
  return { id, title: spec.title, concept: spec.concept, features, metrics, estimate: estimate(id, quantities, needs.residents, research, overrides) }
}

function closestGate(site: SiteContext, candidates: LngLat[]): LngLat | undefined {
  const to = site.nearestRoad?.at
  if (!to) return candidates[0]
  return candidates.reduce((best, c) => (lenM([c, to]) < lenM([best, to]) ? c : best), candidates[0])
}

export interface Quantities {
  resGfa: number
  nonResGfa: number
  shopGfa: number
  roadArea: number
  parkingSurface: number
  parkingUnder: number
  greenArea: number
  transformers: number
  water: number
  hot: number
  heat: number
  power: number
  sewer: number
  boilerKw: number
}

/** Rate for a line: user's figure > web-researched with source > model assumption. */
function rateFor(key: string, fallback: number, basis: string, research?: ResearchedRate[], overrides?: Record<string, number>, scale = 1, researchKey = key) {
  const o = overrides?.[key]
  if (typeof o === 'number' && o > 0) return { rate: o, trust: 'assumption' as Trust, basis: 'Ставка введена пользователем', rfq: true, source: undefined }
  const r = research?.find((x) => x.key === researchKey && x.value > 0)
  if (r) {
    return {
      rate: r.value * scale, trust: (scale === 1 ? 'confirmed' : 'calculated') as Trust, rfq: false, source: r.source,
      basis: scale === 1 ? `Опубликованная цена: ${r.quote ?? r.source.title}` : `Пересчитано от опубликованной цены (×${scale.toFixed(2)} для класса жилья): ${r.source.title}`,
    }
  }
  return { rate: fallback, trust: 'assumption' as Trust, basis, rfq: true, source: undefined }
}

export function estimate(id: VariantId, q: Quantities, residents: number, research?: ResearchedRate[], overrides?: Record<string, number>): Variant['estimate'] {
  const spec = VARIANTS[id]
  const lines: EstimateLine[] = []
  const line = (key: string, group: EstimateLine['group'], label: string, qty: number, unit: string, fallback: number, basis: string, scale = 1, inTotal = true, researchKey = key) => {
    if (qty <= 0) return
    const r = rateFor(key, fallback, basis, research, overrides, scale, researchKey)
    const total = Math.round(qty * r.rate)
    lines.push({ key, group, label, qty: Math.round(qty * 100) / 100, unit, rate: Math.round(r.rate), total: inTotal ? total : 0, trust: r.trust, basis: inTotal ? r.basis : `${r.basis} Входит в стоимость строительства, отдельно не суммируется (${total.toLocaleString('ru-RU')} ₸).`, source: r.source, rfq: r.rfq })
  }
  const R = RATES
  // Housing rate: a researched average applies to Standard; the other classes keep their ratio to it.
  const housingScale = spec.housingRate / VARIANTS.standard.housingRate
  // The user's own housing rate is per variant (key housing_m2_<variant>).
  line(`housing_m2_${id}`, 'buildings', `Жилые дома (${spec.title})`, q.resGfa, 'м²', spec.housingRate, ASSUMED, housingScale, true, 'housing_m2')
  line(`social_m2_${id}`, 'buildings', spec.extraSocial ? 'Школа, детский сад, амбулатория' : 'Школа и детский сад', q.nonResGfa - q.shopGfa, 'м²', spec.socialRate, ASSUMED)
  line('shop_m2', 'buildings', R.shop_m2.label, q.shopGfa, 'м²', R.shop_m2.rate, R.shop_m2.basis)
  line('road_m2', 'roads', R.road_m2.label, q.roadArea, 'м²', R.road_m2.rate, R.road_m2.basis)
  line('parking_surface', 'parking', R.parking_surface.label, q.parkingSurface, 'маш.-мест', R.parking_surface.rate, R.parking_surface.basis)
  line('parking_underground', 'parking', R.parking_underground.label, q.parkingUnder, 'маш.-мест', R.parking_underground.rate, R.parking_underground.basis)
  line('water_m', 'water', R.water_m.label, q.water, 'м', R.water_m.rate, R.water_m.basis)
  line('hot_m', 'hot', R.hot_m.label, q.hot, 'м', R.hot_m.rate, R.hot_m.basis)
  line('heat_m', 'heat', R.heat_m.label, q.heat, 'м', R.heat_m.rate, R.heat_m.basis)
  line('boiler_kw', 'heat', R.boiler_kw.label, q.boilerKw, 'кВт', R.boiler_kw.rate, R.boiler_kw.basis)
  line('power_m', 'power', R.power_m.label, q.power, 'м', R.power_m.rate, R.power_m.basis)
  line('transformer', 'power', R.transformer.label, q.transformers, 'шт', R.transformer.rate, R.transformer.basis)
  line('sewer_m', 'sewer', R.sewer_m.label, q.sewer, 'м', R.sewer_m.rate, R.sewer_m.basis)
  line(`green_m2_${id}`, 'green', 'Озеленение и благоустройство', q.greenArea, 'м²', spec.landscapingRate, ASSUMED)

  const smr = lines.reduce((a, l) => a + l.total, 0)
  const pct = (key: string, group: EstimateLine['group'], label: string, p: { value: number; basis: string }) =>
    lines.push({ key, group, label, qty: p.value * 100, unit: '% СМР', rate: Math.round(smr / 100), total: Math.round(smr * p.value), trust: 'assumption', basis: p.basis, rfq: true })
  pct('design', 'design', 'Проектирование и изыскания', DESIGN_PCT)
  pct('logistics', 'logistics', 'Логистика: доставка материалов и техники', LOGISTICS_PCT)

  // Materials: sized from the plan, priced for reference only (they are inside the rates above).
  const builtArea = q.resGfa + q.nonResGfa
  line('concrete_m3', 'materials', R.concrete_m3.label, builtArea * INTENSITY.concreteM3PerM2, 'м³', R.concrete_m3.rate, `${R.concrete_m3.basis} ${INTENSITY.basis}`, 1, false)
  line('rebar_t', 'materials', R.rebar_t.label, builtArea * INTENSITY.rebarTPerM2, 'т', R.rebar_t.rate, `${R.rebar_t.basis} ${INTENSITY.basis}`, 1, false)
  line('asphalt_t', 'materials', R.asphalt_t.label, q.roadArea * INTENSITY.asphaltTPerM2, 'т', R.asphalt_t.rate, `${R.asphalt_t.basis} ${INTENSITY.basis}`, 1, false)

  const subtotal = lines.reduce((a, l) => a + l.total, 0)
  const total = Math.round(subtotal * (1 + CONTINGENCY_PCT))
  return { lines, total, perResidentKzt: Math.round(total / residents), perM2Kzt: Math.round(total / Math.max(1, q.resGfa)), contingencyPct: CONTINGENCY_PCT * 100 }
}
