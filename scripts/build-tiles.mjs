// Splits the OSM building snapshot into the three things the app streams separately:
//   public/data/tiles/{z}/{x}/{y}.pbf  footprints as vector tiles, LOD 1–2: MapLibre loads only tiles in view,
//                                      simplifies them at low zoom and evicts them from its cache
//   public/data/blocks/{i}_{j}.json    exact footprints per 1 km block, LOD 3 detail loaded near the camera
//   public/data/buildings.json         attributes of every building for the city models, no geometry
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { GeoJSONVT } from '@maplibre/geojson-vt'
import { fromGeojsonVt } from '@maplibre/vt-pbf'

const SRC = new URL('../data/osm/buildings.geojson', import.meta.url)
const OUT = new URL('../public/data/', import.meta.url)
const MIN_ZOOM = 10
const MAX_ZOOM = 15 // MapLibre overzooms these tiles beyond z15
// LOD 1: at city scale only buildings of at least this footprint are drawn.
const MIN_AREA_M2 = { 10: 800, 11: 400, 12: 150 }
const BLOCK_M = 1000
const LAYER = 'buildings'

const MY = 110540
const MX = 111320 * Math.cos((44.85 * Math.PI) / 180)
const r5 = (v) => Math.round(v * 1e5) / 1e5

const fc = JSON.parse(await readFile(SRC, 'utf8'))
const centroid = (ring) => {
  const n = ring.length - 1
  let x = 0, y = 0
  for (let i = 0; i < n; i++) [x, y] = [x + ring[i][0], y + ring[i][1]]
  return [r5(x / n), r5(y / n)]
}

// --- attributes ---
const attributes = fc.features.map((f) => ({ ...f.properties, c: centroid(f.geometry.coordinates[0]) }))

// --- vector tiles: a lean feature per building, styled on the client through feature-state ---
const lean = (minArea) => ({
  type: 'FeatureCollection',
  features: fc.features
    .filter((f) => f.properties.a >= minArea)
    .map((f) => ({ type: 'Feature', geometry: f.geometry, properties: { id: f.properties.id } })),
})
const lon2x = (lon, z) => Math.floor(((lon + 180) / 360) * 2 ** z)
const lat2y = (lat, z) => {
  const r = (lat * Math.PI) / 180
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z)
}
const lons = attributes.map((b) => b.c[0]), lats = attributes.map((b) => b.c[1])
const [W, E, S, N] = [Math.min(...lons) - 0.01, Math.max(...lons) + 0.01, Math.min(...lats) - 0.01, Math.max(...lats) + 0.01]

await rm(new URL('tiles/', OUT), { recursive: true, force: true })
let tiles = 0, bytes = 0
for (let z = MIN_ZOOM; z <= MAX_ZOOM; z++) {
  const index = new GeoJSONVT(lean(MIN_AREA_M2[z] ?? 0), { maxZoom: z, indexMaxZoom: z, indexMaxPoints: 0 })
  for (let x = lon2x(W, z); x <= lon2x(E, z); x++)
    for (let y = lat2y(N, z); y <= lat2y(S, z); y++) {
      const tile = index.getTile(z, x, y)
      if (!tile?.features.length) continue
      const pbf = fromGeojsonVt({ [LAYER]: tile }, { version: 2, extent: 4096 })
      await mkdir(new URL(`tiles/${z}/${x}/`, OUT), { recursive: true })
      await writeFile(new URL(`tiles/${z}/${x}/${y}.pbf`, OUT), pbf)
      tiles++
      bytes += pbf.length
    }
}

// --- LOD 3 blocks: exact rings, never clipped at tile edges, for facades and roofs ---
await rm(new URL('blocks/', OUT), { recursive: true, force: true })
await mkdir(new URL('blocks/', OUT), { recursive: true })
const blocks = new Map()
for (const f of fc.features) {
  const [x, y] = centroid(f.geometry.coordinates[0])
  const key = `${Math.floor((x * MX) / BLOCK_M)}_${Math.floor((y * MY) / BLOCK_M)}`
  if (!blocks.has(key)) blocks.set(key, [])
  blocks.get(key).push([f.properties.id, f.geometry.coordinates[0]])
}
for (const [key, items] of blocks) await writeFile(new URL(`blocks/${key}.json`, OUT), JSON.stringify(items))

await writeFile(new URL('buildings.json', OUT), JSON.stringify(attributes))
await writeFile(
  new URL('blocks/index.json', OUT),
  JSON.stringify({ sizeM: BLOCK_M, blocks: [...blocks.entries()].map(([key, items]) => ({ key, count: items.length })) }),
)
console.log(`tiles: ${tiles} (${(bytes / 1e6).toFixed(1)} MB, z${MIN_ZOOM}–${MAX_ZOOM}); blocks: ${blocks.size}; attributes: ${attributes.length}`)
