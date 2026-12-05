// Interactive map of the AI City Planner: the twin's MapLibre base map with existing buildings in 3D,
// and the generated district drawn with deck.gl on top (buildings, streets, parking, parks, stops,
// utility networks). Rotate with right-drag / Ctrl+drag, tilt in 3D, click any object for details.
import { useEffect, useMemo, useRef } from 'react'
import * as maplibregl from 'maplibre-gl'
import type { Map as MlMap } from 'maplibre-gl'
import { MapboxOverlay } from '@deck.gl/mapbox'
import { GeoJsonLayer } from '@deck.gl/layers'
import type { PickingInfo } from '@deck.gl/core'
import { CITY_VIEW, tone, type Theme } from '../config'
import { patchMapForDeck } from '../map/deck/compat'
import { resolveStyle } from '../map/style'
import type { FeatureKind, LngLat, PlanFeature, VariantId } from './types'

export type PlanLayer = 'buildings' | 'land' | 'roads' | 'transport' | 'networks'
export const LAYER_LABEL: Record<PlanLayer, string> = {
  buildings: 'Здания',
  land: 'Дворы, парки, парковки',
  roads: 'Улицы',
  transport: 'Транспорт',
  networks: 'Инженерные сети',
}

const GROUP: Record<FeatureKind, PlanLayer | 'site'> = {
  residential: 'buildings', school: 'buildings', kindergarten: 'buildings', shop: 'buildings', clinic: 'buildings', boiler: 'buildings',
  park: 'land', parking: 'land', site: 'site',
  road: 'roads', intersection: 'roads',
  stop: 'transport', bus_route: 'transport',
  net_water: 'networks', net_hot: 'networks', net_heat: 'networks', net_power: 'networks', net_sewer: 'networks',
}

type RGBA = [number, number, number, number]
const RESIDENTIAL: Record<VariantId, RGBA> = { economy: [176, 172, 164, 255], standard: [214, 190, 150, 255], premium: [236, 228, 212, 255] }
export const KIND_COLOR: Record<FeatureKind, RGBA> = {
  residential: [214, 190, 150, 255],
  school: [242, 166, 0, 255],
  kindergarten: [242, 120, 56, 255],
  shop: [155, 109, 214, 255],
  clinic: [224, 85, 97, 255],
  boiler: [122, 127, 135, 255],
  park: [63, 154, 74, 150],
  parking: [110, 118, 132, 170],
  site: [51, 140, 237, 18],
  road: [205, 210, 218, 255],
  intersection: [255, 255, 255, 230],
  stop: [34, 197, 94, 255],
  bus_route: [34, 197, 94, 200],
  net_water: [47, 134, 235, 255],
  net_hot: [232, 96, 60, 255],
  net_heat: [242, 166, 0, 255],
  net_power: [255, 212, 0, 255],
  net_sewer: [150, 100, 60, 255],
}
export const NET_LABEL: Partial<Record<FeatureKind, string>> = {
  net_water: 'Холодная вода', net_hot: 'Горячая вода', net_heat: 'Отопление', net_power: 'Электричество', net_sewer: 'Канализация', bus_route: 'Автобус',
}

const lineWidth = (f: PlanFeature) => {
  const p = f.properties
  if (p.kind === 'road') return p.widthM ?? 7
  if (p.kind === 'bus_route') return 3
  if (p.kind === 'site') return 2
  return 1.6 // networks
}

interface Props {
  features: PlanFeature[]
  variant: VariantId
  theme: Theme
  view3d: boolean
  layers: Record<PlanLayer, boolean>
  /** JRC Global Surface Water 1984–2021 under the plan: where water has ever stood. */
  waterHistory?: boolean
  /** A new key flies the camera to the plan. */
  focus?: { center: LngLat; key: number }
  selectedId?: string
  onPick: (f: PlanFeature | null) => void
}

export function PlannerMap(props: Props) {
  const container = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MlMap | null>(null)
  const overlayRef = useRef<MapboxOverlay | null>(null)
  const latest = useRef(props)
  latest.current = props

  const layers = useMemo(() => {
    const { features, layers: on, view3d, variant, selectedId } = props
    const visible = features.filter((f) => {
      const g = GROUP[f.properties.kind]
      return g === 'site' || on[g]
    })
    const flat = visible.filter((f) => GROUP[f.properties.kind] !== 'buildings')
    const solids = visible.filter((f) => GROUP[f.properties.kind] === 'buildings')
    const color = (f: PlanFeature): RGBA => {
      if (f.id === selectedId) return [51, 140, 237, 255]
      return f.properties.kind === 'residential' ? RESIDENTIAL[variant] : KIND_COLOR[f.properties.kind]
    }
    const common = { pickable: true, autoHighlight: true, highlightColor: [51, 140, 237, 120] as RGBA, onClick: (i: PickingInfo) => latest.current.onPick((i.object as PlanFeature) ?? null) }
    return [
      new GeoJsonLayer<PlanFeature['properties']>({
        id: 'plan-ground',
        // Networks are offset copies of streets: draw them after roads so both stay visible.
        data: { type: 'FeatureCollection', features: [...flat].sort((a, b) => order(a) - order(b)) } as never,
        ...common,
        filled: true,
        stroked: true,
        getFillColor: (f) => color(f as unknown as PlanFeature),
        getLineColor: (f) => {
          const k = (f as unknown as PlanFeature).properties.kind
          return k === 'site' ? [51, 140, 237, 220] : k === 'park' || k === 'parking' ? [0, 0, 0, 0] : color(f as unknown as PlanFeature)
        },
        getLineWidth: (f) => lineWidth(f as unknown as PlanFeature),
        lineWidthUnits: 'meters',
        lineWidthMinPixels: 1,
        pointType: 'circle',
        getPointRadius: (f) => ((f as unknown as PlanFeature).properties.kind === 'stop' ? 9 : (f as unknown as PlanFeature).properties.kind === 'net_power' ? 7 : 3),
        pointRadiusUnits: 'meters',
        pointRadiusMinPixels: 2,
        updateTriggers: { getFillColor: [selectedId, variant], getLineColor: [selectedId, variant] },
      }),
      new GeoJsonLayer<PlanFeature['properties']>({
        id: 'plan-buildings',
        data: { type: 'FeatureCollection', features: solids } as never,
        ...common,
        extruded: view3d,
        wireframe: view3d,
        filled: true,
        stroked: !view3d,
        getElevation: (f) => (f as unknown as PlanFeature).properties.height ?? 10,
        getFillColor: (f) => color(f as unknown as PlanFeature),
        getLineColor: [40, 40, 40, 160],
        lineWidthMinPixels: 1,
        material: { ambient: 0.45, diffuse: 0.6, shininess: 16, specularColor: [60, 64, 70] },
        updateTriggers: { getFillColor: [selectedId, variant] },
      }),
    ]
  }, [props.features, props.layers, props.view3d, props.variant, props.selectedId])

  // Map: created once per theme.
  useEffect(() => {
    let cancelled = false
    let map: MlMap | undefined
    resolveStyle(props.theme, 'day').then(({ style }) => {
      if (cancelled || !container.current) return
      map = new maplibregl.Map({ container: container.current, style, ...CITY_VIEW, maxPitch: 80, attributionControl: { compact: true } })
      mapRef.current = map
      patchMapForDeck(map)
      map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right')
      map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left')
      const overlay = new MapboxOverlay({ interleaved: true, layers: [] })
      overlayRef.current = overlay
      map.addControl(overlay)
      map.on('style.load', () => {
        addContextBuildings(map!, props.theme)
        addWaterHistory(map!, Boolean(latest.current.waterHistory))
        overlay.setProps({ layers: latestLayers.current })
        const f = latest.current.focus
        if (f) map!.jumpTo({ center: f.center, zoom: 16.2, pitch: latest.current.view3d ? 58 : 0, bearing: latest.current.view3d ? -25 : 0 })
      })
    })
    return () => {
      cancelled = true
      overlayRef.current = null
      mapRef.current = null
      map?.remove()
    }
  }, [props.theme])

  const latestLayers = useRef(layers)
  latestLayers.current = layers
  useEffect(() => {
    overlayRef.current?.setProps({ layers })
  }, [layers])

  useEffect(() => {
    if (props.focus) mapRef.current?.flyTo({ center: props.focus.center, zoom: 16.2, pitch: props.view3d ? 58 : 0, bearing: props.view3d ? -25 : 0, duration: 1600 })
  }, [props.focus?.key])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    map.easeTo({ pitch: props.view3d ? 58 : 0, bearing: props.view3d ? map.getBearing() || -25 : 0, duration: 700 })
    if (map.getLayer(CONTEXT_LAYER)) map.setLayoutProperty(CONTEXT_LAYER, 'visibility', props.view3d ? 'visible' : 'none')
  }, [props.view3d])

  useEffect(() => {
    const map = mapRef.current
    if (map?.getLayer(WATER_LAYER)) map.setLayoutProperty(WATER_LAYER, 'visibility', props.waterHistory ? 'visible' : 'none')
  }, [props.waterHistory])

  // maplibre-gl.css makes its container position: relative, so the full-screen box is a wrapper.
  return (
    <div className="absolute inset-0" aria-label="Карта проекта: 3D-модель микрорайона">
      <div ref={container} className="h-full w-full" />
    </div>
  )
}

const ORDER: Partial<Record<FeatureKind, number>> = { site: 0, park: 1, parking: 2, road: 3, bus_route: 5, intersection: 6, stop: 7 }
const order = (f: PlanFeature) => ORDER[f.properties.kind] ?? 4

const CONTEXT_LAYER = 'planner-context-buildings'
/** Existing city buildings (OpenFreeMap / OSM) in neutral grey, so the new district is seen in context. */
function addContextBuildings(map: MlMap, theme: Theme) {
  if (!map.getSource('openmaptiles') || map.getLayer(CONTEXT_LAYER)) return
  map.addLayer({
    id: CONTEXT_LAYER,
    type: 'fill-extrusion',
    source: 'openmaptiles',
    'source-layer': 'building',
    minzoom: 13,
    paint: {
      'fill-extrusion-color': tone(theme) === 'dark' ? '#4a4d52' : '#d7d5d0',
      'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 8],
      'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
      'fill-extrusion-opacity': 0.75,
    },
  })
}

const WATER_LAYER = 'planner-water-history'
/** Satellite record of surface water 1984–2021 (darker blue = more often under water), incl. floods and rice paddies. */
function addWaterHistory(map: MlMap, visible: boolean) {
  if (map.getSource('jrc-gsw')) return
  map.addSource('jrc-gsw', {
    type: 'raster',
    tiles: ['https://storage.googleapis.com/global-surface-water/tiles2021/occurrence/{z}/{x}/{y}.png'],
    tileSize: 256,
    maxzoom: 13,
    attribution: 'Вода 1984–2021: EC JRC / Google, Global Surface Water',
  })
  map.addLayer({ id: WATER_LAYER, type: 'raster', source: 'jrc-gsw', layout: { visibility: visible ? 'visible' : 'none' }, paint: { 'raster-opacity': 0.75 } })
}
