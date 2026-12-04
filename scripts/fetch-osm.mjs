// Builds offline datasets for Kyzylorda from OpenStreetMap (Overpass API).
// Output: data/osm/buildings.geojson (source for scripts/build-tiles.mjs), public/data/city.geojson, roads.geojson
// Raw responses are cached in scripts/.cache — delete it to refresh.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'

const BBOX = [44.775, 65.44, 44.882, 65.565] // south, west, north, east
// Roads get a margin so highways that briefly leave the city box (M-32 in the south) stay connected.
const ROAD_BBOX = [BBOX[0] - 0.02, BBOX[1] - 0.02, BBOX[2] + 0.02, BBOX[3] + 0.02]
const ENDPOINT = 'https://overpass-api.de/api/interpreter'
const CACHE = new URL('./.cache/', import.meta.url)
const OUT = new URL('../public/data/', import.meta.url)
const OSM_OUT = new URL('../data/osm/', import.meta.url)
const SYRDARYA_WAY = 22498405

const QUERIES = {
  infra: `[out:json][timeout:90];(
    way["waterway"~"river|canal"](${BBOX});
    way["bridge"]["highway"~"primary|secondary|tertiary|trunk"](${BBOX});
    way["power"="plant"](${BBOX});
    nwr["power"="substation"](${BBOX});
    node["man_made"="chimney"](${BBOX});
  );out tags geom qt;`,
  buildings: `[out:json][timeout:180];way["building"](${BBOX});out tags geom qt;`,
  roads: `[out:json][timeout:90];way["highway"~"^(trunk|primary|secondary|tertiary)(_link)?$"](${ROAD_BBOX});out tags geom qt;`,
  // Every way people can walk or drive on, for evacuation and emergency-service routing.
  streets: `[out:json][timeout:180];way["highway"~"^(trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|pedestrian|footway|path|steps|track|cycleway)(_link)?$"](${BBOX});out tags geom qt;`,
  emergency: `[out:json][timeout:90];(
    nwr["amenity"~"^(fire_station|hospital|clinic|police)$"](${BBOX});
    nwr["emergency"~"^(assembly_point|ambulance_station)$"](${BBOX});
    nwr["leisure"~"^(park|stadium|pitch)$"](${BBOX});
    nwr["place"="square"](${BBOX});
  );out tags center qt;`,
}

async function overpass(name) {
  const file = new URL(`${name}.json`, CACHE)
  if (existsSync(file)) return JSON.parse(await readFile(file, 'utf8'))
  for (let attempt = 1; attempt <= 6; attempt++) {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'digital-twin-kyzylorda/0.1' },
      body: 'data=' + encodeURIComponent(QUERIES[name]),
    }).catch(() => null)
    const text = res?.ok ? await res.text() : ''
    try {
      const json = JSON.parse(text)
      await mkdir(CACHE, { recursive: true })
      await writeFile(file, text)
      return json
    } catch {
      const wait = 5000 * attempt
      console.warn(`overpass ${name}: attempt ${attempt} failed, retry in ${wait / 1000}s`)
      await new Promise((r) => setTimeout(r, wait))
    }
  }
  throw new Error(`Overpass query "${name}" failed`)
}

// --- geometry (local equirectangular metres, good enough at city scale) ---
const LAT0 = 44.85
const MX = 111320 * Math.cos((LAT0 * Math.PI) / 180)
const MY = 110540
const r5 = (v) => Math.round(v * 1e5) / 1e5
const ring = (geom) => geom.map((p) => [r5(p.lon), r5(p.lat)])

function area(r) {
  let s = 0
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1])
  return Math.abs(s / 2) * MX * MY
}
const centroid = (r) => {
  const n = r.length - (r[0][0] === r.at(-1)[0] && r[0][1] === r.at(-1)[1] ? 1 : 0)
  let x = 0, y = 0
  for (let i = 0; i < n; i++) { x += r[i][0]; y += r[i][1] }
  return [x / n, y / n]
}
function inside([x, y], r) {
  let c = false
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c
  }
  return c
}
function segDist([px, py], [ax, ay], [bx, by]) {
  const [x, y, x1, y1, x2, y2] = [px * MX, py * MY, ax * MX, ay * MY, bx * MX, by * MY]
  const dx = x2 - x1, dy = y2 - y1
  const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy || 1)))
  return Math.hypot(x - x1 - t * dx, y - y1 - t * dy)
}
const lineDist = (p, line) => {
  let d = Infinity
  for (let i = 1; i < line.length; i++) d = Math.min(d, segDist(p, line[i - 1], line[i]))
  return d
}
function crosses(a, b) {
  const cross = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
  for (let i = 1; i < a.length; i++)
    for (let j = 1; j < b.length; j++) {
      const [p1, p2, q1, q2] = [a[i - 1], a[i], b[j - 1], b[j]]
      if (cross(p1, p2, q1) * cross(p1, p2, q2) < 0 && cross(q1, q2, p1) * cross(q1, q2, p2) < 0) return true
    }
  return false
}

// --- city layers ---
const infra = await overpass('infra')
const ways = infra.elements.filter((e) => e.geometry)
const river = ring(ways.find((w) => w.id === SYRDARYA_WAY).geometry)

// Syr Darya flows S→N through the city then turns W: right bank = north/east (historic centre).
const iA = river.findIndex(([, lat]) => lat >= BBOX[0] + 0.002)
const iB = river.findIndex(([lon, lat], i) => i > iA && lat > 44.855 && lon < 65.455)
const reach = river.slice(iA, iB + 1)
const [W, S, E, N] = [BBOX[1], BBOX[0], BBOX[3], BBOX[2]]
const rightBank = [...reach, [reach.at(-1)[0], N], [E, N], [E, S], [reach[0][0], S], reach[0]]
const leftBank = [...reach, [W, reach.at(-1)[1]], [W, S], [reach[0][0], S], reach[0]]

const num = (v) => (v && Number.isFinite(parseFloat(v)) ? parseFloat(v) : undefined)
const feature = (geometry, properties) => ({ type: 'Feature', geometry, properties })
const city = []

city.push(
  feature({ type: 'Polygon', coordinates: [rightBank] }, {
    kind: 'zone', id: 'right-bank', name: 'Правый берег', label: [65.515, 44.853],
    note: 'Исторический центр, плотная застройка, основные соцобъекты',
  }),
  feature({ type: 'Polygon', coordinates: [leftBank] }, {
    kind: 'zone', id: 'left-bank', name: 'Левый берег', label: [65.468, 44.823],
    note: 'Новый развивающийся район, административный центр',
  }),
  feature({ type: 'LineString', coordinates: river }, { kind: 'river', id: 'syrdarya', name: 'Сырдарья' }),
)

const canalNames = new Set()
for (const w of ways.filter((w) => w.tags.waterway === 'canal' && w.tags.name)) {
  canalNames.add(w.tags.name)
  city.push(feature({ type: 'LineString', coordinates: ring(w.geometry) }, { kind: 'canal', id: `canal-${w.id}`, name: w.tags.name }))
}

const BRIDGES = {
  531185446: { id: 'bridge-central', name: 'Центральный мост через Сырдарью', lanes: 4 },
  113615046: { id: 'bridge-m32', name: 'Мост трассы М-32 (южный обход)', lanes: 2 },
}
const bridgeWays = ways.filter((w) => w.tags.bridge && crosses(ring(w.geometry), river))
for (const [osmId, meta] of Object.entries(BRIDGES)) {
  const w = bridgeWays.find((b) => b.id === Number(osmId))
  if (w) city.push(feature({ type: 'LineString', coordinates: ring(w.geometry) }, { kind: 'bridge', ...meta, capacity: meta.lanes * 1800 }))
}

const chp = ways.find((w) => w.tags.power === 'plant' && w.tags['name:en']?.includes('Kyzylorda'))
if (chp) city.push(feature({ type: 'Polygon', coordinates: [ring(chp.geometry)] }, {
  kind: 'chp', id: 'chp', name: 'Кызылординская ТЭЦ', label: centroid(ring(chp.geometry)),
}))

for (const s of infra.elements.filter((e) => e.tags.power === 'substation')) {
  const pt = s.type === 'node' ? [r5(s.lon), r5(s.lat)] : centroid(ring(s.geometry))
  const kv = Number(s.tags.voltage) / 1000 || 110
  city.push(feature({ type: 'Point', coordinates: pt.map(r5) }, {
    kind: 'substation', id: `ss-${s.id}`, name: s.tags.name ? `ПС «${s.tags.name}»` : 'Подстанция', kv,
  }))
}

// Height is rarely tagged in Kyzylorda; 120 m is an estimate for a CHP stack of this size.
for (const c of infra.elements.filter((e) => e.tags.man_made === 'chimney')) {
  city.push(feature({ type: 'Point', coordinates: [r5(c.lon), r5(c.lat)] }, {
    kind: 'chimney', id: `chimney-${c.id}`, name: 'Дымовая труба ТЭЦ', height: num(c.tags.height) ?? 120,
  }))
}

// --- buildings ---
const raw = await overpass('buildings')
const waterLines = [river, ...city.filter((f) => f.properties.kind === 'canal').map((f) => f.geometry.coordinates)]
const CELL = 100
const cellKey = ([lon, lat]) => `${Math.floor((lon * MX) / CELL)}:${Math.floor((lat * MY) / CELL)}`

const items = raw.elements
  .filter((e) => e.geometry?.length >= 4)
  .map((e) => {
    const r = ring(e.geometry)
    if (r[0][0] !== r.at(-1)[0] || r[0][1] !== r.at(-1)[1]) r.push(r[0])
    return { e, r, a: area(r), c: centroid(r) }
  })
  .filter((b) => b.a >= 8)

const built = new Map()
for (const b of items) built.set(cellKey(b.c), (built.get(cellKey(b.c)) ?? 0) + b.a)

const buildings = items.map(({ e, r, a, c }) => {
  const t = e.tags
  return feature({ type: 'Polygon', coordinates: [r] }, {
    id: e.id,
    b: t.building,
    lv: num(t['building:levels']),
    h: num(t.height),
    nm: t.name ?? t['name:ru'] ?? t['name:kk'],
    am: t.amenity ?? t.shop ?? t.office,
    a: Math.round(a),
    z: inside(c, rightBank) ? 'R' : inside(c, leftBank) ? 'L' : undefined,
    wd: Math.round(Math.min(...waterLines.map((l) => lineDist(c, l)))),
    dn: Math.round(Math.min(1, (built.get(cellKey(c)) ?? 0) / (CELL * CELL)) * 100) / 100,
  })
})

// --- main roads for the traffic model ---
const bridgeFeatures = city.filter((f) => f.properties.kind === 'bridge')
const roads = (await overpass('roads')).elements
  .filter((e) => e.geometry?.length >= 2)
  .map((e) => {
    const t = e.tags
    const line = ring(e.geometry)
    const mid = line[Math.floor(line.length / 2)]
    const br = t.bridge && crosses(line, river)
      ? bridgeFeatures.find((b) => lineDist(mid, b.geometry.coordinates) < 80)?.properties.id
      : undefined
    return feature({ type: 'LineString', coordinates: line }, {
      id: e.id,
      hw: t.highway.replace('_link', ''),
      ln: num(t.lanes),
      ow: t.oneway === 'yes' || t.oneway === '-1' ? 1 : undefined,
      nm: t.name ?? t['name:ru'] ?? t['name:kk'] ?? t.ref,
      br,
    })
  })

// --- streets and emergency facilities (loaded by the app only when the emergency module opens) ---
const WALK_ONLY = new Set(['footway', 'path', 'steps', 'pedestrian', 'cycleway'])
const streets = (await overpass('streets')).elements
  .filter((e) => e.geometry?.length >= 2)
  .map((e) => {
    const hw = e.tags.highway.replace('_link', '')
    return feature({ type: 'LineString', coordinates: ring(e.geometry) }, {
      id: e.id,
      hw,
      car: WALK_ONLY.has(hw) || e.tags.motor_vehicle === 'no' ? undefined : 1,
      steps: hw === 'steps' ? 1 : undefined,
      nm: e.tags.name ?? e.tags['name:ru'] ?? e.tags['name:kk'],
    })
  })

const FACILITY = { fire_station: 'fire', hospital: 'hospital', clinic: 'clinic', police: 'police', assembly_point: 'assembly', ambulance_station: 'ambulance' }
const facilities = (await overpass('emergency')).elements
  .map((e) => {
    const t = e.tags
    const at = e.type === 'node' ? [e.lon, e.lat] : e.center && [e.center.lon, e.center.lat]
    const kind = FACILITY[t.amenity] ?? FACILITY[t.emergency] ?? (t.leisure || t.place ? 'open_space' : undefined)
    if (!at || !kind) return null
    return feature({ type: 'Point', coordinates: at.map(r5) }, {
      id: `${e.type}-${e.id}`, kind, sub: t.leisure ?? t.place, nm: t.name ?? t['name:ru'] ?? t['name:kk'],
    })
  })
  .filter(Boolean)

await mkdir(OUT, { recursive: true })
await writeFile(new URL('streets.geojson', OUT), JSON.stringify({ type: 'FeatureCollection', features: streets }))
await writeFile(new URL('facilities.geojson', OUT), JSON.stringify({ type: 'FeatureCollection', features: facilities }))
await writeFile(new URL('roads.geojson', OUT), JSON.stringify({ type: 'FeatureCollection', features: roads }))
await writeFile(new URL('city.geojson', OUT), JSON.stringify({ type: 'FeatureCollection', features: city }))
await mkdir(OSM_OUT, { recursive: true })
await writeFile(new URL('buildings.geojson', OSM_OUT), JSON.stringify({ type: 'FeatureCollection', features: buildings }))
console.log(`city: ${city.length} features (canals: ${[...canalNames].join(', ')})`)
console.log(`buildings: ${buildings.length}`)
console.log(`streets: ${streets.length}; facilities: ${JSON.stringify(Object.groupBy(facilities, (f) => f.properties.kind), (k, v) => (Array.isArray(v) ? v.length : v))}`)
console.log(`roads: ${roads.length} (on bridges: ${roads.filter((r) => r.properties.br).map((r) => r.properties.br).join(', ')})`)
