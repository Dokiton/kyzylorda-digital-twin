import { addProtocol, type ExpressionSpecification, type GeoJSONSource, type Map as MlMap } from 'maplibre-gl'
import { DATA_URL, FALLBACK_HEIGHT_M, tone, type Daylight, type Theme } from '../config'
import type { Building, BuildingSource, CityFC, ColorMode, DistrictFeature } from '../types'
import type { LayerGroups } from './MapView'
import { HOUSE_WALLS, MATERIALS, SCALES, STATUS, VERIFICATION, accent, typeColors } from './palette'
import { SATELLITE_LAYER, imageryPaint, sunLight } from './style'
import { LOD3_ZOOM } from './lod'

export const SRC = { buildings: 'twin-buildings', district: 'twin-district', city: 'twin-city', selection: 'twin-selection', tiles: 'openmaptiles' }
export const SOURCE_LAYER = 'buildings' // layer name inside public/data/tiles
export const LAYER = {
  zonesFill: 'zones-fill',
  zonesLine: 'zones-line',
  chp: 'chp-fill',
  water: 'water-lines',
  twin: 'buildings-twin-3d',
  district: 'buildings-district-3d',
  tiles: 'buildings-tiles-3d',
  selection: 'selection-cap',
  ground: 'deck-ground-anchor',
}
export const CLICKABLE = [LAYER.twin, LAYER.district, LAYER.tiles, LAYER.chp, LAYER.zonesFill]

// Tiles exist only where there are buildings. A missing one comes back as a 404 from a static host,
// or as index.html from the dev server's SPA fallback, which MapLibre would try to parse as a tile:
// both are answered here with an empty tile.
const TILE_PROTOCOL = 'twin-tiles'
addProtocol(TILE_PROTOCOL, async (params, abort) => {
  const res = await fetch(params.url.replace(`${TILE_PROTOCOL}://`, `${location.origin}/`), { signal: abort.signal })
  const isTile = res.ok && !(res.headers.get('content-type') ?? '').includes('text/html')
  return { data: isTile ? await res.arrayBuffer() : new ArrayBuffer(0) }
})

const ZONE_COLOR: Record<'light' | 'dark', ExpressionSpecification> = {
  light: ['match', ['get', 'id'], 'left-bank', '#f2a600', '#257de0'],
  dark: ['match', ['get', 'id'], 'left-bank', '#d28e05', '#338ced'],
}

// Stable per-building variety: the OSM id picks one of the material shades.
const variant = (colors: string[]): ExpressionSpecification =>
  colors.length === 1
    ? (colors[0] as unknown as ExpressionSpecification)
    : (['match', ['%', ['abs', ['get', 'id']], colors.length], ...colors.slice(0, -1).flatMap((c, i) => [i, c]), colors.at(-1)] as unknown as ExpressionSpecification)

/** Where a building metric is read from: twin buildings carry them in feature-state, see setBuildingMetrics. */
type Read = (prop: string) => ExpressionSpecification
const fromState: Read = (prop) => ['feature-state', prop]
const num = (read: Read, prop: string): ExpressionSpecification => ['to-number', ['coalesce', read(prop), 0]]
const str = (read: Read, prop: string): ExpressionSpecification => ['to-string', ['coalesce', read(prop), '']]

export function buildingColor(mode: ColorMode, theme: Theme, read: Read = fromState): ExpressionSpecification {
  const selected = (base: ExpressionSpecification) =>
    ['case', ['boolean', ['feature-state', 'selected'], false], accent(theme), base] as ExpressionSpecification
  // From LOD 3 on, private houses carry a pitched roof (deck.gl), so their walls turn to plaster.
  if (mode === 'realistic' && read === fromState)
    return ['step', ['zoom'], selected(baseColor(mode, theme, read, false)), LOD3_ZOOM, selected(baseColor(mode, theme, read, true))] as ExpressionSpecification
  return selected(baseColor(mode, theme, read, false))
}

function baseColor(mode: ColorMode, theme: Theme, read: Read, walls: boolean): ExpressionSpecification {
  let base: ExpressionSpecification
  if (mode === 'realistic') {
    base = [
      'match', str(read, 'cls'),
      ['house', 'aux'], variant(walls ? HOUSE_WALLS : MATERIALS.roofs),
      ['apartments', 'commercial'], variant(MATERIALS.concrete),
      'social', MATERIALS.sandstone,
      MATERIALS.graphite,
    ]
    // Facade colour read from photos by AI reconstruction wins over the generic material.
    base = ['case', ['!=', str(read, 'fc'), ''], ['to-color', str(read, 'fc'), MATERIALS.graphite], base] as ExpressionSpecification
  } else if (mode === 'type') {
    const c = typeColors(theme)
    base = ['match', str(read, 'group'), 'house', c.house, 'apartments', c.apartments, 'social', c.social, c.other]
  } else if (mode === 'verified') {
    const v = VERIFICATION
    base = ['match', str(read, 'geo'), 'confirmed', v.confirmed.color, 'reconstructed', v.reconstructed.color, 'assumed', v.assumed.color, 'virtual', v.virtual.color, v.insufficient.color]
  } else {
    const s = SCALES[mode]
    const colors = s.colors(theme)
    base = ['interpolate', ['linear'], num(read, s.prop), ...s.stops.flatMap((v, i) => [v, colors[i]])] as ExpressionSpecification
  }
  return base
}

const tileHeight: ExpressionSpecification = ['coalesce', ['get', 'render_height'], FALLBACK_HEIGHT_M]
const fromTiles: Read = (prop) => (prop === 'height' ? tileHeight : ['get', prop])
// On imagery the buildings are slightly see-through so footprints blend with the photographed ground.
const extrusionOpacity = (theme: Theme) => (theme === 'satellite' ? 0.88 : 0.92)

export function addTwinLayers(
  map: MlMap,
  opts: { city: CityFC; theme: Theme; mode: ColorMode; daylight: Daylight },
) {
  const { city, theme, mode } = opts
  const t = tone(theme)
  const before = map.getStyle().layers.find((l) => l.type === 'symbol')?.id

  // Hide the basemap's own buildings: we draw our own 3D layers.
  for (const l of map.getStyle().layers) if (l.id.startsWith('building')) map.setLayoutProperty(l.id, 'visibility', 'none')
  setDaylight(map, opts.daylight)

  map.addSource(SRC.city, { type: 'geojson', data: city, promoteId: 'id' })
  // Footprints stream as vector tiles (only those in view); metrics come in through feature-state.
  map.addSource(SRC.buildings, {
    type: 'vector',
    tiles: [`${TILE_PROTOCOL}://${DATA_URL.tiles.replace(/^\//, '')}`],
    minzoom: 10,
    maxzoom: 15,
    promoteId: { [SOURCE_LAYER]: 'id' },
  })
  map.addSource(SRC.district, { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, promoteId: 'id' })
  map.addSource(SRC.selection, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })

  const kind = (k: string): ExpressionSpecification => ['==', ['get', 'kind'], k]

  map.addLayer({
    id: LAYER.zonesFill, type: 'fill', source: SRC.city, filter: kind('zone'),
    paint: { 'fill-color': ZONE_COLOR[t], 'fill-opacity': ['case', ['boolean', ['feature-state', 'selected'], false], 0.14, 0.06] },
  }, before)
  map.addLayer({
    id: LAYER.zonesLine, type: 'line', source: SRC.city, filter: kind('zone'),
    paint: { 'line-color': ZONE_COLOR[t], 'line-width': 1.5, 'line-dasharray': [3, 2], 'line-opacity': 0.7 },
  }, before)
  map.addLayer({
    id: LAYER.chp, type: 'fill', source: SRC.city, filter: kind('chp'),
    paint: { 'fill-color': STATUS.critical, 'fill-opacity': theme === 'satellite' ? 0.12 : 0.25, 'fill-outline-color': STATUS.critical },
  }, before)
  map.addLayer({
    id: LAYER.water, type: 'line', source: SRC.city, filter: ['in', ['get', 'kind'], ['literal', ['river', 'canal']]],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': theme === 'light' ? '#4fa3d9' : theme === 'satellite' ? '#7dd3fc' : '#2b6f9e',
      'line-width': ['interpolate', ['linear'], ['zoom'], 11, ['match', ['get', 'kind'], 'river', 3, 1], 16, ['match', ['get', 'kind'], 'river', 14, 3]],
      // The real river is visible on imagery; only the canals need drawing there.
      'line-opacity': ['match', ['get', 'kind'], 'river', theme === 'satellite' ? 0 : 0.35, 0.8],
    },
  }, before)

  if (map.getSource(SRC.tiles)) {
    map.addLayer({
      id: LAYER.tiles, type: 'fill-extrusion', source: SRC.tiles, 'source-layer': 'building', minzoom: 12,
      layout: { visibility: 'none' },
      paint: {
        'fill-extrusion-color': buildingColor('height', theme, fromTiles),
        'fill-extrusion-height': tileHeight,
        'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
        'fill-extrusion-opacity': extrusionOpacity(theme),
        'fill-extrusion-vertical-gradient': true,
      },
    }, before)
  }
  const twinPaint = {
    'fill-extrusion-color': buildingColor(mode, theme),
    'fill-extrusion-height': ['coalesce', ['feature-state', 'height'], 0] as ExpressionSpecification,
    'fill-extrusion-opacity': extrusionOpacity(theme),
    'fill-extrusion-vertical-gradient': true,
  }
  map.addLayer({ id: LAYER.twin, type: 'fill-extrusion', source: SRC.buildings, 'source-layer': SOURCE_LAYER, paint: twinPaint }, before)
  map.addLayer({ id: LAYER.district, type: 'fill-extrusion', source: SRC.district, paint: twinPaint }, before)
  map.addLayer({
    id: LAYER.selection, type: 'fill-extrusion', source: SRC.selection,
    paint: {
      'fill-extrusion-color': accent(theme),
      'fill-extrusion-base': ['get', 'height'],
      'fill-extrusion-height': ['+', ['get', 'height'], 1.5],
    },
  }, before)

  // Insertion point for deck.gl's ground layers (traffic, heat): above the basemap's own road lines,
  // which share their geometry and would paint over them, but below the labels.
  const layers = map.getStyle().layers
  let lastRoad = -1
  layers.forEach((l, i) => {
    if (l.type === 'line' && /highway|road|railway|transportation|tunnel|bridge/.test(l.id)) lastRoad = i
  })
  const labelsAfterRoads = layers.slice(lastRoad + 1).find((l) => l.type === 'symbol')?.id
  map.addLayer({ id: LAYER.ground, type: 'background', paint: { 'background-opacity': 0 } }, labelsAfterRoads)
}

export function setDaylight(map: MlMap, daylight: Daylight) {
  map.setLight(sunLight(daylight))
  if (map.getLayer(SATELLITE_LAYER)) {
    const paint = imageryPaint(daylight)
    for (const k of Object.keys(paint) as (keyof typeof paint)[]) map.setPaintProperty(SATELLITE_LAYER, k, paint[k])
  }
}

/** Map feature behind a twin building: OSM buildings live in the tiles, scenario ones in their own source. */
export const buildingTarget = (id: number) =>
  id < 0 ? { source: SRC.district, id } : { source: SRC.buildings, sourceLayer: SOURCE_LAYER, id }

const STATE_KEYS = ['height', 'cls', 'group', 'kw', 'solarKwp', 'waterStress', 'heatTemp', 'geo', 'fc'] as const

/**
 * Hands building metrics to the map as feature-state. Only buildings whose metrics object changed
 * since the last call are written, so a scenario that touches a few buildings costs a few writes.
 */
export function setBuildingMetrics(map: MlMap, buildings: Building[], shown: Map<number, Building>) {
  for (const b of buildings) {
    if (shown.get(b.id) === b) continue
    const state: Record<string, unknown> = {}
    for (const k of STATE_KEYS) state[k] = b[k] ?? ''
    map.setFeatureState(buildingTarget(b.id), state)
    shown.set(b.id, b)
  }
}

export function setDistrict(map: MlMap, features: DistrictFeature[]) {
  const data = { type: 'FeatureCollection' as const, features: features.map((f) => ({ ...f, properties: { id: f.properties.id } })) }
  ;(map.getSource(SRC.district) as GeoJSONSource | undefined)?.setData(data)
}

export function setBuildingSource(map: MlMap, source: BuildingSource) {
  for (const id of [LAYER.twin, LAYER.district]) map.setLayoutProperty(id, 'visibility', source === 'twin' ? 'visible' : 'none')
  if (map.getLayer(LAYER.tiles)) map.setLayoutProperty(LAYER.tiles, 'visibility', source === 'tiles' ? 'visible' : 'none')
}

/** MapLibre-side layers of each toggle group; bridges, substations, traffic and heat live in deck.gl. */
export function setLayerGroupVisible(map: MlMap, group: keyof LayerGroups, visible: boolean) {
  const ids = { zones: [LAYER.zonesFill, LAYER.zonesLine], water: [LAYER.water], energy: [LAYER.chp], bridges: [], traffic: [], heat: [] }[group]
  for (const id of ids) map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none')
}
