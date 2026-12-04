// Adds buildings that OpenStreetMap is missing, from Microsoft's Global ML Building Footprints
// (footprints traced by a neural network on satellite imagery; ODbL). Only footprints that overlap
// no OSM building are added, marked src: 'ml'. Heights are not in the dataset for Kazakhstan.
// Input/output: data/osm/buildings.geojson (written by fetch-osm.mjs); raw files cached in scripts/.cache.
// Run after fetch-osm.mjs and before build-tiles.mjs.
import { readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'

const BBOX = [65.44, 44.775, 65.565, 44.882] // west, south, east, north — same city box as fetch-osm.mjs
const INDEX_URL = 'https://minedbuildings.z5.web.core.windows.net/global-buildings/dataset-links.csv'
const CACHE = new URL('./.cache/', import.meta.url)
const OSM = new URL('../data/osm/buildings.geojson', import.meta.url)
const CITY = new URL('../public/data/city.geojson', import.meta.url)
const ML_ID_BASE = 9_000_000_000 // above any OSM way id, below 2^53
const MIN_AREA_M2 = 20

const MY = 110540
const MX = 111320 * Math.cos((44.85 * Math.PI) / 180)

/** Bing-style quadkey of the tile containing a point. */
function quadkey(lon, lat, z) {
  const n = 2 ** z
  const x = Math.floor(((lon + 180) / 360) * n)
  const s = Math.sin((lat * Math.PI) / 180)
  const y = Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n)
  let q = ''
  for (let i = z; i > 0; i--) q += ((x >> (i - 1)) & 1) + 2 * ((y >> (i - 1)) & 1)
  return q
}

async function datasetFile(qk) {
  const file = new URL(`ms-buildings-${qk}.csv.gz`, CACHE)
  if (existsSync(file)) return readFile(file)
  const index = await (await fetch(INDEX_URL)).text()
  const row = index.split('\n').find((l) => l.startsWith('Kazakhstan,') && l.split(',')[1] === qk)
  if (!row) throw new Error(`No Microsoft footprints for quadkey ${qk}`)
  const url = row.split(',')[2]
  console.log(`downloading ${url}`)
  const buf = Buffer.from(await (await fetch(url)).arrayBuffer())
  await writeFile(file, buf)
  return buf
}

const area = (r) => {
  let s = 0
  for (let i = 0; i < r.length - 1; i++) s += r[i][0] * MX * r[i + 1][1] * MY - r[i + 1][0] * MX * r[i][1] * MY
  return Math.abs(s / 2)
}
const centroid = (r) => {
  const n = r.length - 1
  let x = 0, y = 0
  for (let i = 0; i < n; i++) [x, y] = [x + r[i][0], y + r[i][1]]
  return [x / n, y / n]
}
const inside = ([x, y], r) => {
  let c = false
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c
  }
  return c
}
const segDist = (p, a, b) => {
  const [px, py, ax, ay, bx, by] = [p[0] * MX, p[1] * MY, a[0] * MX, a[1] * MY, b[0] * MX, b[1] * MY]
  const [dx, dy] = [bx - ax, by - ay]
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)))
  return Math.hypot(px - ax - t * dx, py - ay - t * dy)
}
const lineDist = (p, line) => {
  let d = Infinity
  for (let i = 1; i < line.length; i++) d = Math.min(d, segDist(p, line[i - 1], line[i]))
  return d
}
const r5 = (v) => Math.round(v * 1e5) / 1e5

const osm = JSON.parse(await readFile(OSM, 'utf8'))
const osmOnly = osm.features.filter((f) => f.properties.src !== 'ml') // re-runs replace earlier ML additions
const city = JSON.parse(await readFile(CITY, 'utf8')).features
const zone = (id) => city.find((f) => f.properties.id === id).geometry.coordinates[0]
const [rightBank, leftBank] = [zone('right-bank'), zone('left-bank')]
const waterLines = city.filter((f) => f.properties.kind === 'river' || f.properties.kind === 'canal').map((f) => f.geometry.coordinates)

// Spatial index of OSM footprints, 40 m cells.
const CELL = 40
const key = (x, y) => `${Math.floor((x * MX) / CELL)}:${Math.floor((y * MY) / CELL)}`
const grid = new Map()
for (const f of osmOnly) {
  const r = f.geometry.coordinates[0]
  const xs = r.map((p) => p[0]), ys = r.map((p) => p[1])
  for (let i = Math.floor((Math.min(...xs) * MX) / CELL); i <= Math.floor((Math.max(...xs) * MX) / CELL); i++)
    for (let j = Math.floor((Math.min(...ys) * MY) / CELL); j <= Math.floor((Math.max(...ys) * MY) / CELL); j++) {
      const k = `${i}:${j}`
      if (!grid.has(k)) grid.set(k, [])
      grid.get(k).push(r)
    }
}
const overlapsOsm = (r, c) => {
  const near = new Set()
  for (const p of [c, ...r]) for (const o of grid.get(key(p[0], p[1])) ?? []) near.add(o)
  for (const o of near) if (inside(c, o) || inside(centroid(o), r) || r.some((p) => inside(p, o))) return true
  return false
}

const quadkeys = new Set([[BBOX[0], BBOX[1]], [BBOX[2], BBOX[1]], [BBOX[0], BBOX[3]], [BBOX[2], BBOX[3]]].map(([x, y]) => quadkey(x, y, 9)))
const added = []
for (const qk of quadkeys) {
  const lines = gunzipSync(await datasetFile(qk)).toString('utf8').split('\n')
  for (const line of lines) {
    if (!line.trim()) continue
    const f = JSON.parse(line)
    const r = f.geometry.coordinates[0].map(([x, y]) => [r5(x), r5(y)])
    const c = centroid(r)
    if (c[0] < BBOX[0] || c[0] > BBOX[2] || c[1] < BBOX[1] || c[1] > BBOX[3]) continue
    const a = area(r)
    if (a < MIN_AREA_M2 || overlapsOsm(r, c)) continue
    added.push({ r, c, a, h: f.properties.height > 0 ? Math.round(f.properties.height * 10) / 10 : undefined })
  }
}

// Built-up density per 100 m cell, now with both sources.
const DCELL = 100
const dkey = ([x, y]) => `${Math.floor((x * MX) / DCELL)}:${Math.floor((y * MY) / DCELL)}`
const built = new Map()
for (const f of osmOnly) built.set(dkey(centroid(f.geometry.coordinates[0])), (built.get(dkey(centroid(f.geometry.coordinates[0]))) ?? 0) + f.properties.a)
for (const b of added) built.set(dkey(b.c), (built.get(dkey(b.c)) ?? 0) + b.a)

const mlFeatures = added.map((b, i) => ({
  type: 'Feature',
  geometry: { type: 'Polygon', coordinates: [b.r] },
  properties: {
    id: ML_ID_BASE + i,
    b: 'yes',
    src: 'ml',
    h: b.h,
    a: Math.round(b.a),
    z: inside(b.c, rightBank) ? 'R' : inside(b.c, leftBank) ? 'L' : undefined,
    wd: Math.round(Math.min(...waterLines.map((l) => lineDist(b.c, l)))),
    dn: Math.round(Math.min(1, (built.get(dkey(b.c)) ?? 0) / (DCELL * DCELL)) * 100) / 100,
  },
}))

await writeFile(OSM, JSON.stringify({ type: 'FeatureCollection', features: [...osmOnly, ...mlFeatures] }))
const byBank = Object.groupBy(mlFeatures, (f) => f.properties.z ?? 'outside')
console.log(`ML buildings added: ${mlFeatures.length} (${Object.entries(byBank).map(([k, v]) => `${k}: ${v.length}`).join(', ')}), OSM: ${osmOnly.length}`)
