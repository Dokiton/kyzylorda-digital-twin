import type { LayerSpecification, LightSpecification, StyleSpecification, SymbolLayerSpecification } from 'maplibre-gl'
import { SATELLITE, STYLE_TIMEOUT_MS, STYLE_URL, type Daylight, type Theme } from '../config'

export const SATELLITE_LAYER = 'satellite-imagery'

const OFFLINE_BG: Record<Theme, string> = { light: '#f2f1ee', dark: '#121417', satellite: '#2b2822' }

/** Minimal style used when the network is unavailable: our own local data still renders. */
const offlineStyle = (theme: Theme): StyleSpecification => ({
  version: 8,
  sources: {},
  layers: [{ id: 'background', type: 'background', paint: { 'background-color': OFFLINE_BG[theme] } }],
})

/**
 * Directional sun by day. At night a dim blue light colour darkens the walls
 * (in MapLibre, intensity changes shading contrast, not brightness).
 */
export const sunLight = (daylight: Daylight): LightSpecification =>
  daylight === 'day'
    ? { anchor: 'viewport', color: '#fff7ed', intensity: 0.55, position: [1.4, 210, 35] }
    : { anchor: 'viewport', color: '#3a4566', intensity: 0.4, position: [1.4, 210, 35] }

export const imageryPaint = (daylight: Daylight) =>
  daylight === 'day'
    ? { 'raster-brightness-max': 1, 'raster-saturation': -0.05, 'raster-contrast': 0.05 }
    : { 'raster-brightness-max': 0.32, 'raster-saturation': -0.45, 'raster-contrast': 0.1 }

const fetchJson = async <T,>(url: string, init?: RequestInit): Promise<T> => {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(STYLE_TIMEOUT_MS) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return (await res.json()) as T
}

async function imageryReachable(): Promise<boolean> {
  const { z, x, y } = SATELLITE.probeTile
  const url = SATELLITE.tiles.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y))
  try {
    await fetch(url, { mode: 'no-cors', signal: AbortSignal.timeout(STYLE_TIMEOUT_MS) })
    return true
  } catch {
    return false
  }
}

/** Street and district names from OpenFreeMap, restyled to stay legible on top of imagery. */
const asImageryLabel = (l: SymbolLayerSpecification): SymbolLayerSpecification => ({
  ...l,
  paint: {
    ...l.paint,
    'text-color': '#f8fafc',
    'text-halo-color': 'rgba(15, 23, 42, 0.85)',
    'text-halo-width': 1.4,
    'text-opacity': 0.9,
    'icon-opacity': 0.75,
  },
})

async function satelliteStyle(daylight: Daylight) {
  const [labels, imagery] = await Promise.all([
    fetchJson<StyleSpecification>(STYLE_URL.dark).catch(() => null),
    imageryReachable(),
  ])
  if (!imagery) return { style: offlineStyle('satellite'), online: false }

  const symbols = (labels?.layers ?? []).filter((l): l is SymbolLayerSpecification => l.type === 'symbol')
  const style: StyleSpecification = {
    version: 8,
    ...(labels?.glyphs && { glyphs: labels.glyphs }),
    ...(labels?.sprite && { sprite: labels.sprite }),
    sources: {
      ...(labels ? { openmaptiles: labels.sources.openmaptiles } : {}),
      satellite: { type: 'raster', tiles: [SATELLITE.tiles], tileSize: 256, maxzoom: SATELLITE.maxzoom, attribution: SATELLITE.attribution },
    },
    layers: [
      { id: SATELLITE_LAYER, type: 'raster', source: 'satellite', paint: imageryPaint(daylight) } as LayerSpecification,
      ...symbols.map(asImageryLabel),
    ],
  }
  return { style, online: Boolean(labels) }
}

/** Online style (OpenFreeMap vector or Esri imagery), or a local blank style when offline. */
export async function resolveStyle(theme: Theme, daylight: Daylight): Promise<{ style: StyleSpecification; online: boolean }> {
  if (theme === 'satellite') return satelliteStyle(daylight)
  try {
    return { style: await fetchJson<StyleSpecification>(STYLE_URL[theme]), online: true }
  } catch {
    return { style: offlineStyle(theme), online: false }
  }
}

const IDENTIFY = 'https://services.arcgisonline.com/arcgis/rest/services/World_Imagery/MapServer/identify'

/** Capture date of the Esri image under a point (from Esri's imagery metadata), e.g. "25.08.2024". */
export async function imageryDate([lon, lat]: [number, number]): Promise<string | undefined> {
  const d = 0.01
  const params = new URLSearchParams({
    geometry: `${lon},${lat}`, geometryType: 'esriGeometryPoint', sr: '4326', layers: 'all', tolerance: '1',
    mapExtent: `${lon - d},${lat - d},${lon + d},${lat + d}`, imageDisplay: '600,600,96', returnGeometry: 'false', f: 'json',
  })
  const r = await fetchJson<{ results?: { layerName: string; attributes: Record<string, string> }[] }>(`${IDENTIFY}?${params}`)
  const a = r.results?.find((x) => x.layerName === 'World Imagery')?.attributes
  const ymd = a?.['DATE (YYYYMMDD)']
  if (ymd && /^\d{8}$/.test(ymd)) return `${ymd.slice(6, 8)}.${ymd.slice(4, 6)}.${ymd.slice(0, 4)}`
  const m = a?.SRC_DATE2 && /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(a.SRC_DATE2)
  return m ? `${m[2].padStart(2, '0')}.${m[1].padStart(2, '0')}.${m[3]}` : undefined
}
