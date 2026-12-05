// Real geography for the planner: the twin's OpenStreetMap snapshot (public/data, built by
// scripts/fetch-osm.mjs) plus a live Overpass API query around the chosen plot when it is reachable.
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { LineString, Polygon, Position } from 'geojson'
import { distanceToLine, inRing } from '../../src/lib/geo.js'
import { findFreeSite } from '../../src/sim/district.js'
import type { CityFC, RawBuilding, RoadFC } from '../../src/types.js'
import type { LngLat, NearbyItem, SiteContext, Source } from '../../src/planner/types.js'

const OVERPASS = 'https://overpass-api.de/api/interpreter'
const USER_AGENT = 'kyzylorda-digital-twin/0.1 (AI City Planner)'

interface Snapshot {
  buildings: RawBuilding[]
  city: CityFC
  roads: RoadFC
  facilities: { features: { geometry: { coordinates: LngLat }; properties: { kind: string; nm?: string; sub?: string } }[] }
}

let snapshot: Promise<Snapshot> | undefined
export function loadSnapshot(root: string): Promise<Snapshot> {
  const read = async <T,>(f: string) => JSON.parse(await readFile(path.join(root, 'public/data', f), 'utf8')) as T
  snapshot ??= Promise.all([read<RawBuilding[]>('buildings.json'), read<CityFC>('city.geojson'), read<RoadFC>('roads.geojson'), read<Snapshot['facilities']>('facilities.geojson')]).then(
    ([buildings, city, roads, facilities]) => ({ buildings, city, roads, facilities }),
  )
  snapshot.catch(() => (snapshot = undefined))
  return snapshot
}

export const distanceM = (a: Position, b: Position) => {
  const kx = 111320 * Math.cos((a[1] * Math.PI) / 180)
  return Math.hypot((a[0] - b[0]) * kx, (a[1] - b[1]) * 110540)
}

function siteHelpers(city: CityFC) {
  const river = (city.features.find((f) => f.properties.kind === 'river')?.geometry as LineString).coordinates
  const banks = city.features.filter((f) => f.properties.kind === 'zone')
  const bankOf = (p: Position) => {
    const zone = banks.find((f) => inRing(p, (f.geometry as Polygon).coordinates[0]))
    return zone ? (zone.properties.id === 'left-bank' ? ('L' as const) : ('R' as const)) : undefined
  }
  return { river, bankOf }
}

/** Nearest empty plot of the needed size, next to a road, on the requested bank. */
export async function pickSite(root: string, near: LngLat, bank: 'L' | 'R' | 'any', sizeM: number, accept?: (p: LngLat) => boolean) {
  const s = await loadSnapshot(root)
  const ctx = siteHelpers(s.city)
  const roadNodes = s.roads.features.flatMap((f) => (f.geometry as LineString).coordinates as LngLat[])
  const site = findFreeSite(near, s.buildings.map((b) => b.c), roadNodes, ctx, { clearM: sizeM / 2 + 40, bank: bank === 'any' ? undefined : bank, accept })
  if (!site) throw new Error('В радиусе 4 км от указанного места нет свободного участка нужного размера у дороги (по данным OSM).')
  return { center: site, movedM: Math.round(distanceM(near, site)) }
}

const ROAD_KIND: Record<string, string> = { trunk: 'магистраль', primary: 'главная улица', secondary: 'улица районного значения', tertiary: 'улица' }

/** Everything known around the plot: OSM snapshot first, then live OSM through Overpass. */
export async function siteContext(root: string, center: LngLat, movedM: number): Promise<SiteContext> {
  const s = await loadSnapshot(root)
  const { river, bankOf } = siteHelpers(s.city)
  const today = new Date().toISOString().slice(0, 10)
  const sources: Source[] = [{ title: 'OpenStreetMap — снимок данных цифрового двойника (public/data, scripts/fetch-osm.mjs)', url: 'https://www.openstreetmap.org/copyright', note: '© участники OpenStreetMap, ODbL' }]
  const gaps: string[] = []
  const near = (kind: string, at: LngLat, name?: string): NearbyItem => ({ kind, name, at, distanceM: Math.round(distanceM(center, at)) })
  const within = (items: NearbyItem[], r: number) => items.filter((i) => i.distanceM <= r).sort((a, b) => a.distanceM - b.distanceM)

  // Nearest road vertex of the main network (trunk…tertiary).
  let road: SiteContext['nearestRoad']
  for (const f of s.roads.features) {
    for (const p of (f.geometry as LineString).coordinates as LngLat[]) {
      const d = distanceM(center, p)
      if (!road || d < road.distanceM) road = { at: p, distanceM: Math.round(d), kind: ROAD_KIND[f.properties.hw] ?? f.properties.hw, name: f.properties.nm }
    }
  }

  const subs = s.city.features.filter((f) => f.properties.kind === 'substation').map((f) => ({ ...near('substation', f.geometry.coordinates as LngLat, f.properties.name), kv: (f.properties as { kv?: number }).kv }))
  subs.sort((a, b) => a.distanceM - b.distanceM)
  const chpF = s.city.features.find((f) => f.properties.kind === 'chp')
  const chp = chpF?.properties.label ? near('chp', chpF.properties.label as LngLat, chpF.properties.name) : undefined

  const byAmenity = (re: RegExp, kind: string) => s.buildings.filter((b) => b.am && re.test(b.am)).map((b) => near(kind, b.c, b.nm))
  let schools = within(byAmenity(/^school$/, 'school'), 2000)
  let kindergartens = within(byAmenity(/^kindergarten$/, 'kindergarten'), 2000)
  let clinics = within([...byAmenity(/^(clinic|hospital|doctors)$/, 'clinic'), ...s.facilities.features.filter((f) => ['clinic', 'hospital'].includes(f.properties.kind)).map((f) => near('clinic', f.geometry.coordinates, f.properties.nm))], 3000)
  let shops = within(byAmenity(/^(supermarket|convenience|marketplace|mall|retail)$/, 'shop'), 1500)
  let busStops: NearbyItem[] = []

  // Live OSM: bus stops are not in the snapshot; schools and shops get refreshed.
  try {
    const [lng, lat] = center
    const q = `[out:json][timeout:20];(
      node(around:1500,${lat},${lng})[highway=bus_stop];
      nwr(around:2000,${lat},${lng})[amenity~"^(school|kindergarten|clinic|hospital|doctors)$"];
      nwr(around:1500,${lat},${lng})[shop~"^(supermarket|convenience|mall)$"];
    );out center tags;`
    const res = await fetch(OVERPASS, { method: 'POST', headers: { 'user-agent': USER_AGENT, 'content-type': 'application/x-www-form-urlencoded' }, body: `data=${encodeURIComponent(q)}`, signal: AbortSignal.timeout(25_000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const els = ((await res.json()) as { elements: { lat?: number; lon?: number; center?: { lat: number; lon: number }; tags?: Record<string, string> }[] }).elements
    const pt = (e: (typeof els)[number]): LngLat | undefined => (e.lon != null && e.lat != null ? [e.lon, e.lat] : e.center ? [e.center.lon, e.center.lat] : undefined)
    const live = (test: (t: Record<string, string>) => boolean, kind: string) =>
      els.flatMap((e) => {
        const p = pt(e)
        return p && e.tags && test(e.tags) ? [near(kind, p, e.tags.name ?? e.tags['name:ru'] ?? e.tags['name:kk'])] : []
      })
    busStops = within(live((t) => t.highway === 'bus_stop', 'stop'), 1500)
    const merge = (a: NearbyItem[], b: NearbyItem[], r: number) => within([...b, ...a.filter((x) => !b.some((y) => distanceM(x.at, y.at) < 80))], r)
    schools = merge(schools, live((t) => t.amenity === 'school', 'school'), 2000)
    kindergartens = merge(kindergartens, live((t) => t.amenity === 'kindergarten', 'kindergarten'), 2000)
    clinics = merge(clinics, live((t) => /^(clinic|hospital|doctors)$/.test(t.amenity ?? ''), 'clinic'), 3000)
    shops = merge(shops, live((t) => Boolean(t.shop), 'shop'), 1500)
    sources.push({ title: 'OpenStreetMap — живой запрос Overpass API (остановки, школы, детсады, поликлиники, магазины)', url: 'https://overpass-api.de/', accessed: today, note: '© участники OpenStreetMap, ODbL' })
  } catch (e) {
    gaps.push(`Overpass API недоступен (${(e as Error).message}): остановки общественного транспорта не загружены, соцобъекты — из локального снимка OSM.`)
  }
  gaps.push('Трассы и мощности существующих сетей водопровода, канализации, тепла и газа не публикуются в открытых данных: точки подключения условные до получения технических условий.')

  return {
    center,
    bank: bankOf(center),
    movedM,
    riverM: Math.round(distanceToLine(center, river)),
    nearestRoad: road,
    substation: subs[0],
    chp,
    schools: schools.slice(0, 8),
    kindergartens: kindergartens.slice(0, 8),
    clinics: clinics.slice(0, 6),
    shops: shops.slice(0, 8),
    busStops: busStops.slice(0, 8),
    buildingsWithin500: s.buildings.filter((b) => distanceM(center, b.c) <= 500).length,
    sources,
    gaps,
  }
}
