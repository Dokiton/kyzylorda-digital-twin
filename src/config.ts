export const CITY_VIEW = {
  center: [65.5092, 44.8488] as [number, number],
  zoom: 14.8,
  pitch: 58,
  bearing: -20,
}

export type Theme = 'light' | 'dark' | 'satellite'
export type Daylight = 'day' | 'night'

/** Palettes and UI chrome come in two tones; satellite imagery reads best with the dark one. */
export const tone = (theme: Theme): 'light' | 'dark' => (theme === 'light' ? 'light' : 'dark')

export const STYLE_URL = {
  light: 'https://tiles.openfreemap.org/styles/positron',
  dark: 'https://tiles.openfreemap.org/styles/dark', // OpenFreeMap's dark-matter
}

export const SATELLITE = {
  tiles: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
  attribution: 'Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community',
  // Over Kyzylorda real imagery ends at z17; deeper levels return a "Map data not yet available" tile.
  maxzoom: 17,
  probeTile: { z: 14, x: 11173, y: 5903 }, // covers central Kyzylorda
}

export const DATA_URL = {
  buildings: '/data/buildings.json',
  tiles: '/data/tiles/{z}/{x}/{y}.pbf',
  blocks: '/data/blocks/',
  city: '/data/city.geojson',
  roads: '/data/roads.geojson',
  streets: '/data/streets.geojson', // loaded with the emergency module
  facilities: '/data/facilities.geojson',
}

export const FALLBACK_HEIGHT_M = 10
export const STYLE_TIMEOUT_MS = 4000
