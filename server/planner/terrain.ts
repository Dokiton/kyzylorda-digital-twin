// Site suitability for the AI City Planner: what is under and around a plot before anything is built.
//   Relief and height above the Syr Darya — Copernicus DEM GLO-30 (public/data/terrain, scripts/build-terrain.mjs)
//   Flood history 1984–2021            — JRC Global Surface Water occurrence (same grid)
//   Soil                               — ISRIC SoilGrids 2.0, live point query (250 m model)
//   Land-use limits                    — water protection zones around the river and canals, protection
//                                        zones of substations and the CHP, from the OSM snapshot
// Every finding says how far it can be trusted; groundwater and bearing capacity are not in any open
// data, so they are listed as surveys to order, never estimated.
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { LineString } from 'geojson'
import { distanceToLine, offsetM } from '../../src/lib/geo.js'
import type { CityFC } from '../../src/types.js'
import type { LngLat, SiteContext, Source, Suitability, TerrainCheck } from '../../src/planner/types.js'

interface Grid {
  bbox: { w: number; s: number; e: number; n: number }
  step: number
  width: number
  height: number
  dem: Int16Array // decimetres, -32768 = no data
  water: Uint8Array // % of months under water 1984–2021
  sources: Source[]
}

let grid: Promise<Grid> | undefined
function loadGrid(root: string): Promise<Grid> {
  grid ??= (async () => {
    const dir = path.join(root, 'public/data/terrain')
    const meta = JSON.parse(await readFile(path.join(dir, 'meta.json'), 'utf8'))
    const dem = await readFile(path.join(dir, 'dem.bin'))
    const water = await readFile(path.join(dir, 'water.bin'))
    return {
      bbox: meta.bbox, step: meta.step, width: meta.width, height: meta.height,
      dem: new Int16Array(dem.buffer, dem.byteOffset, dem.byteLength / 2),
      water: new Uint8Array(water.buffer, water.byteOffset, water.byteLength),
      sources: [
        { title: 'Рельеф: Copernicus DEM GLO-30 (ESA, Airbus), сетка ~70×90 м', url: meta.dem.url, accessed: meta.builtAt },
        { title: 'История затоплений: JRC Global Surface Water 1984–2021 (Pekel et al., Nature 2016)', url: meta.water.url, accessed: meta.builtAt },
      ],
    }
  })()
  grid.catch(() => (grid = undefined))
  return grid
}

/** Cells of a square of side `sizeM` around a point. */
function cellsIn(g: Grid, center: LngLat, sizeM: number) {
  const sw = offsetM(center, -sizeM / 2, -sizeM / 2), ne = offsetM(center, sizeM / 2, sizeM / 2)
  const c0 = Math.floor((sw[0] - g.bbox.w) / g.step), c1 = Math.floor((ne[0] - g.bbox.w) / g.step)
  const r0 = Math.floor((g.bbox.n - ne[1]) / g.step), r1 = Math.floor((g.bbox.n - sw[1]) / g.step)
  const out: number[] = []
  for (let r = Math.max(0, r0); r <= Math.min(g.height - 1, r1); r++)
    for (let c = Math.max(0, c0); c <= Math.min(g.width - 1, c1); c++) out.push(r * g.width + c)
  return out
}

const riverLine = (city: CityFC) => (city.features.find((f) => f.properties.kind === 'river')?.geometry as LineString).coordinates as LngLat[]
const canals = (city: CityFC) => city.features.filter((f) => f.properties.kind === 'canal').map((f) => (f.geometry as LineString).coordinates as LngLat[])

// Working widths, to be confirmed by the akimat's decision on water protection zones for each water body.
const ZONE = { river: 500, canal: 100, substation: 50, chp: 1000 }
const FLOOD = { badAboveRiverM: 2, warnAboveRiverM: 4 }

/** Water surface of the Syr Darya next to the plot: lowest permanently wet cell within 2 km of its nearest river point. */
function riverLevel(g: Grid, river: LngLat[], center: LngLat) {
  let best = river[0], bestD = Infinity
  for (const p of river) {
    const d = Math.hypot((p[0] - center[0]) * 79000, (p[1] - center[1]) * 110540)
    if (d < bestD) [best, bestD] = [p, d]
  }
  let level = Infinity
  for (const i of cellsIn(g, best, 4000)) if (g.water[i] >= 75 && g.dem[i] !== -32768) level = Math.min(level, g.dem[i] / 10)
  return Number.isFinite(level) ? level : undefined
}

/** Quick test used while searching for a plot: no past flooding, not low-lying, outside the river zone. */
export async function plotFilter(root: string, city: CityFC, sizeM: number) {
  const g = await loadGrid(root)
  const river = riverLine(city)
  return (p: LngLat) => {
    if (distanceToLine(p, river) - sizeM / 2 < ZONE.river) return false
    const cells = cellsIn(g, p, sizeM)
    if (cells.some((i) => g.water[i] > 0)) return false
    const lvl = riverLevel(g, river, p)
    const min = Math.min(...cells.map((i) => (g.dem[i] === -32768 ? Infinity : g.dem[i] / 10)))
    return lvl === undefined || min - lvl >= FLOOD.badAboveRiverM
  }
}

interface SoilResult { wrb: string; options: [string, number][]; clay?: number; sand?: number; silt?: number; ph?: number }

/** ISRIC SoilGrids point query (topsoil and 60–100 cm). Slow and rate-limited: short timeout, may be missing. */
async function soilAt([lon, lat]: LngLat): Promise<SoilResult> {
  const base = 'https://rest.isric.org/soilgrids/v2.0'
  const signal = AbortSignal.timeout(20_000)
  const cls = (await (await fetch(`${base}/classification/query?lon=${lon}&lat=${lat}&number_classes=3`, { signal })).json()) as { wrb_class_name: string; wrb_class_probability: [string, number][] }
  const props = new URLSearchParams([['lon', String(lon)], ['lat', String(lat)], ['depth', '60-100cm'], ['value', 'mean'], ...['clay', 'sand', 'silt', 'phh2o'].map((p) => ['property', p])])
  const pj = (await (await fetch(`${base}/properties/query?${props}`, { signal })).json()) as { properties: { layers: { name: string; unit_measure: { d_factor: number }; depths: { values: { mean: number | null } }[] }[] } }
  const val = (name: string) => {
    const l = pj.properties.layers.find((x) => x.name === name)
    const v = l?.depths[0]?.values.mean
    return v == null ? undefined : v / l!.unit_measure.d_factor
  }
  return { wrb: cls.wrb_class_name, options: cls.wrb_class_probability, clay: val('clay'), sand: val('sand'), silt: val('silt'), ph: val('phh2o') }
}

const SOIL_RU: Record<string, string> = {
  Calcisols: 'кальцисоли (карбонатные)', Kastanozems: 'каштановые', Solonetz: 'солонцы', Solonchaks: 'солончаки', Fluvisols: 'аллювиальные (пойменные)',
  Gypsisols: 'гипсовые', Arenosols: 'песчаные', Cambisols: 'камбисоли', Regosols: 'регосоли', Gleysols: 'глеевые (переувлажнённые)',
}
const soilName = (s: string) => SOIL_RU[s] ?? s

export async function siteSuitability(root: string, city: CityFC, site: SiteContext, sizeM: number, siteFiltered: boolean): Promise<Suitability> {
  const g = await loadGrid(root)
  const today = new Date().toISOString().slice(0, 10)
  const checks: TerrainCheck[] = []
  const surveys = new Set<string>([
    'Инженерно-геологические изыскания: бурение скважин, уровень грунтовых вод, несущая способность, агрессивность грунта и воды к бетону',
    'Инженерно-геодезическая съёмка участка (топоплан М 1:500)',
  ])
  const sources = [...g.sources]
  const river = riverLine(city)

  // --- Relief and height above the river ------------------------------------------------------
  const cells = cellsIn(g, site.center, sizeM).filter((i) => g.dem[i] !== -32768)
  const elev = cells.map((i) => g.dem[i] / 10)
  let elevation: Suitability['elevation']
  if (elev.length) {
    const min = Math.min(...elev), max = Math.max(...elev), mean = elev.reduce((a, b) => a + b, 0) / elev.length
    // Steepest step between neighbouring cells (≈66 m east–west, ≈93 m north–south).
    let slope = 0
    for (const i of cells) {
      const e = g.dem[i + 1], s = g.dem[i + g.width]
      if (e !== undefined && e !== -32768 && (i + 1) % g.width) slope = Math.max(slope, Math.abs(e - g.dem[i]) / 10 / 66)
      if (s !== undefined && s !== -32768) slope = Math.max(slope, Math.abs(s - g.dem[i]) / 10 / 93)
    }
    const lvl = riverLevel(g, river, site.center)
    const above = lvl === undefined ? NaN : min - lvl
    elevation = { min: round1(min), mean: round1(mean), max: round1(max), river: lvl ?? NaN, aboveRiver: round1(above), maxSlopePct: round1(slope * 100) }
    checks.push({
      id: 'relief', label: 'Рельеф и уклон', value: `${round1(min)}–${round1(max)} м над уровнем моря, уклон до ${round1(slope * 100)} %`,
      level: slope > 0.08 ? 'bad' : slope > 0.03 ? 'warn' : 'ok', trust: 'calculated',
      basis: 'Copernicus DEM GLO-30, усреднено до ~70×90 м. Это модель поверхности: здания и деревья приподнимают отметки; точность по высоте — несколько метров.',
    })
    if (Number.isFinite(above)) {
      checks.push({
        id: 'height', label: 'Высота над Сырдарьёй', value: `${round1(above)} м (уровень воды рядом ≈ ${round1(lvl!)} м)`,
        level: above < FLOOD.badAboveRiverM ? 'bad' : above < FLOOD.warnAboveRiverM ? 'warn' : 'ok', trust: 'calculated',
        basis: `Самая низкая точка участка минус отметка воды в реке рядом. Меньше ${FLOOD.warnAboveRiverM} м — риск подтопления в паводок; точную отметку 1 % паводка даёт гидрологический расчёт.`,
      })
      if (above < FLOOD.warnAboveRiverM) surveys.add('Гидрологическое заключение: отметка паводка 1 % обеспеченности, нужна ли подсыпка или дамба')
    }
  } else checks.push({ id: 'relief', label: 'Рельеф', value: 'нет данных', level: 'unknown', trust: 'assumption', basis: 'Участок вне области подготовленных данных рельефа.' })

  // --- Flood history ------------------------------------------------------------------------
  const wet = cellsIn(g, site.center, sizeM).map((i) => g.water[i])
  const wetMax = Math.max(0, ...wet), wetShare = wet.filter((v) => v > 0).length / Math.max(1, wet.length)
  checks.push({
    id: 'flood', label: 'Вода на участке в 1984–2021 гг.',
    value: wetMax ? `была на ${Math.round(wetShare * 100)} % площади, до ${wetMax} % месяцев` : 'ни разу не фиксировалась',
    level: wetMax >= 10 ? 'bad' : wetMax > 0 ? 'warn' : 'ok', trust: 'confirmed',
    basis: 'Спутниковые наблюдения Landsat (JRC Global Surface Water). Учитываются и разливы реки, и залитые рисовые чеки, и арыки; ячейка ~70×90 м.',
  })
  if (wetMax > 0) surveys.add('Обследование причин обводнения участка (паводок, рисовые чеки, арыки) и мер инженерной защиты')

  // --- Land-use limits --------------------------------------------------------------------------
  const edge = (d: number) => Math.max(0, Math.round(d - sizeM / 2))
  const dRiver = edge(distanceToLine(site.center, river))
  checks.push({
    id: 'river_zone', label: 'Водоохранная зона Сырдарьи', value: `${dRiver} м от края участка до реки`,
    level: dRiver < ZONE.river ? 'bad' : dRiver < ZONE.river * 1.5 ? 'warn' : 'ok', trust: 'assumption',
    basis: `Рабочая ширина зоны ${ZONE.river} м. По Водному кодексу РК ширину водоохранных зон и полос утверждает акимат — нужно сверить с утверждённым проектом зон.`,
  })
  const dCanal = canals(city).length ? edge(Math.min(...canals(city).map((c) => distanceToLine(site.center, c)))) : Infinity
  if (Number.isFinite(dCanal))
    checks.push({
      id: 'canal_zone', label: 'Каналы и их охранная зона', value: `${dCanal} м до ближайшего канала`,
      level: dCanal < ZONE.canal ? 'bad' : dCanal < ZONE.canal * 2 ? 'warn' : 'ok', trust: 'assumption',
      basis: `Рабочая ширина ${ZONE.canal} м от канала — уточнить у водохозяйственной организации.`,
    })
  if (dRiver < ZONE.river * 1.5 || dCanal < ZONE.canal * 2) surveys.add('Согласование с бассейновой водной инспекцией и акиматом (водоохранные зоны и полосы)')
  if (site.substation) {
    const d = edge(site.substation.distanceM)
    checks.push({
      id: 'substation', label: 'Охранная зона подстанции', value: `${d} м до ближайшей подстанции${site.substation.name && site.substation.name !== 'Подстанция' ? ` «${site.substation.name.replace(/^ПС\s*«?|»$/g, '')}»` : ''}`,
      level: d < ZONE.substation ? 'bad' : 'ok', trust: 'assumption', basis: `Положение — OSM; рабочая охранная зона ${ZONE.substation} м. Трассы ЛЭП в данных проекта нет — проверить по топоплану.`,
    })
  }
  if (site.chp) {
    const d = edge(site.chp.distanceM)
    checks.push({
      id: 'chp', label: 'Санитарно-защитная зона ТЭЦ', value: `${(d / 1000).toFixed(1)} км до ТЭЦ`,
      level: d < ZONE.chp ? 'bad' : 'ok', trust: 'assumption', basis: `Рабочая ширина СЗЗ ${ZONE.chp} м; фактическая — по проекту СЗЗ предприятия.`,
    })
  }

  // --- Soil (live, may be unavailable) ---------------------------------------------------------
  let soil: Suitability['soil']
  try {
    const s = await soilAt(site.center)
    soil = { wrb: s.wrb, wrbOptions: s.options, clayPct: s.clay, sandPct: s.sand, siltPct: s.silt, ph: s.ph, depth: '60–100 см' }
    const top = s.options.map(([n]) => n)
    const saline = top.some((n) => n === 'Solonetz' || n === 'Solonchaks')
    checks.push({
      id: 'soil', label: 'Почва (тип по WRB)', value: s.options.map(([n, p]) => `${soilName(n)} ${p} %`).join(', '),
      level: saline ? 'warn' : 'ok', trust: 'calculated',
      basis: 'ISRIC SoilGrids 2.0 — модель по сетке 250 м, вероятности классов. Это не изыскания: на конкретной точке грунт может отличаться.' + (saline ? ' Среди вероятных — солонцы/солончаки: засоление, агрессивность к бетону.' : ''),
    })
    if (s.clay !== undefined)
      checks.push({
        id: 'texture', label: 'Состав на глубине 60–100 см', value: `глина ${round1(s.clay)} %, песок ${round1(s.sand ?? NaN)} %, пыль ${round1(s.silt ?? NaN)} %`,
        level: s.clay > 35 ? 'warn' : 'ok', trust: 'calculated',
        basis: 'SoilGrids. Много глины — возможны набухание и пучение, нужна оценка по изысканиям.',
      })
    if (s.ph !== undefined)
      checks.push({
        id: 'ph', label: 'Кислотность (pH)', value: String(round1(s.ph)), level: s.ph >= 8.5 ? 'warn' : 'ok', trust: 'calculated',
        basis: 'SoilGrids. pH ≥ 8,5 — щелочной, часто солонцеватый грунт: проверить агрессивность к бетону и арматуре.',
      })
    if (saline || (s.ph ?? 0) >= 8.5) surveys.add('Химический анализ грунта и грунтовых вод на засолённость (сульфаты, хлориды) — выбор сульфатостойкого бетона и гидроизоляции')
    sources.push({ title: 'Почвы: ISRIC SoilGrids 2.0 (модель 250 м, CC BY 4.0)', url: 'https://soilgrids.org', accessed: today })
  } catch (e) {
    checks.push({ id: 'soil', label: 'Почва', value: 'сервис SoilGrids не ответил', level: 'unknown', trust: 'assumption', basis: `Нет данных о почве (${(e as Error).message}). Нужны изыскания.` })
  }

  checks.push({
    id: 'groundwater', label: 'Грунтовые воды и несущая способность', value: 'нет открытых данных', level: 'unknown', trust: 'assumption',
    basis: 'Ни одна открытая база их не содержит. Для пойм рек обычно характерен близкий уровень грунтовых вод — проверить бурением.',
  })

  const bad = checks.filter((c) => c.level === 'bad'), warn = checks.filter((c) => c.level === 'warn')
  const verdict: Suitability['verdict'] = bad.length ? 'unsuitable' : warn.length ? 'caution' : 'suitable'
  const summary =
    verdict === 'unsuitable' ? `Есть ограничения: ${bad.map((c) => c.label).join('; ')}. Строить только после устранения или с инженерной защитой.`
    : verdict === 'caution' ? `Пригоден с оговорками: ${warn.map((c) => c.label).join('; ')}.`
    : 'По открытым данным ограничений не найдено. Окончательно — по изысканиям.'
  return { verdict, summary, checks, soil, elevation, surveys: [...surveys], sources, siteFiltered }
}

const round1 = (v: number) => Math.round(v * 10) / 10
