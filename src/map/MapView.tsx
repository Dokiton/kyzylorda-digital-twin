import { useEffect, useMemo, useRef } from 'react'
import * as maplibregl from 'maplibre-gl'
import type { Map as MlMap, MapMouseEvent } from 'maplibre-gl'
import { MapboxOverlay } from '@deck.gl/mapbox'
import type { Layer } from '@deck.gl/core'
import { TripsLayer } from '@deck.gl/geo-layers'
import type { LineString } from 'geojson'
import { CITY_VIEW, FALLBACK_HEIGHT_M, type Daylight, type Theme } from '../config'
import { polygonAt, ringArea } from '../lib/geo'
import { fromTileGeometry } from '../lib/model'
import type { Building, BuildingSource, CityFC, CityKpi, ColorMode, DistrictFeature, Selection } from '../types'
import { patchMapForDeck } from './deck/compat'
import { PICKABLE_DECK_LAYERS } from './deck/deckLayers'
import { DETAIL_PREFIX, detailBuildingAt } from './deck/details'
import { ROADS_LAYER, tripTime } from './deck/infraLayers'
import {
  CLICKABLE, LAYER, SRC, addTwinLayers, buildingColor, buildingTarget, setBuildingMetrics, setBuildingSource, setDaylight, setDistrict,
  setLayerGroupVisible,
} from './layers'
import type { View } from './lod'
import { resolveStyle } from './style'

export type LayerGroups = Record<'zones' | 'water' | 'energy' | 'bridges' | 'traffic' | 'heat', boolean>
export type CameraKind = 'top' | 'tilt' | 'street' | 'orbit'
/** Camera mode requested from the UI; a new key re-triggers it. */
export interface CameraCommand {
  kind: CameraKind
  key: number
}

/** Camera move requested by the app; a new key triggers the flight. */
export interface Focus {
  center: [number, number]
  zoom: number
  pitch: number
  bearing: number
  key: number
}

interface Props {
  buildings: Building[]
  district: DistrictFeature[]
  city: CityFC
  kpi: CityKpi
  theme: Theme
  daylight: Daylight
  mode: ColorMode
  source: BuildingSource
  groups: LayerGroups
  selection: Selection
  focus?: Focus
  camera?: CameraCommand
  areaMode?: boolean // drag on the map selects an area (also with Shift held)
  onMapTool?: (at: [number, number]) => void // an active map tool takes clicks instead of selection
  onSelect: (s: Selection) => void
  onOnlineChange: (online: boolean) => void
  onView?: (v: View) => void
  deckLayers?: Layer[]
}

export function MapView(props: Props) {
  const container = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MlMap | null>(null)
  const overlayRef = useRef<MapboxOverlay | null>(null)
  const latest = useRef(props)
  latest.current = props

  const byId = useMemo(() => new Map(props.buildings.map((b) => [b.id, b])), [props.buildings])
  const cityById = useMemo(() => new Map(props.city.features.map((f) => [f.properties.id, f.properties])), [props.city])

  // Re-applies all React state onto a freshly loaded style.
  const shownMetrics = useRef(new Map<number, Building>())
  const sync = (map: MlMap) => {
    const p = latest.current
    if (!map.getLayer(LAYER.twin)) {
      addTwinLayers(map, p)
      shownMetrics.current.clear() // a new style starts with empty feature-state
      setBuildingMetrics(map, p.buildings, shownMetrics.current)
      setDistrict(map, p.district)
    }
    setBuildingSource(map, p.source)
    for (const [g, v] of Object.entries(p.groups)) setLayerGroupVisible(map, g as keyof LayerGroups, v)
    applySelection(map, p.selection, null)
    // deck layers are anchored before LAYER.selection, so they can only go in once it exists.
    overlayRef.current?.setProps({ layers: fresh(p.deckLayers) })
  }

  useEffect(() => {
    let cancelled = false
    const markers: maplibregl.Marker[] = []

    resolveStyle(latest.current.theme, latest.current.daylight).then(({ style, online }) => {
      if (cancelled || !container.current) return
      latest.current.onOnlineChange(online)
      const map = new maplibregl.Map({ container: container.current, style, ...CITY_VIEW, maxPitch: 85, attributionControl: { compact: true } })
      mapRef.current = map
      patchMapForDeck(map)
      map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right')
      map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left')

      const overlay = new MapboxOverlay({ interleaved: true, layers: [] })
      overlayRef.current = overlay
      map.addControl(overlay)

      // Settled views only: an orbit or a flight must not reload LOD blocks every frame.
      let viewTimer = 0
      const reportView = () => {
        clearTimeout(viewTimer)
        viewTimer = window.setTimeout(() => {
          const b = map.getBounds()
          latest.current.onView?.({ zoom: map.getZoom(), bounds: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()] })
        }, 250)
      }
      map.on('style.load', () => {
        sync(map)
        reportView()
      })
      map.on('moveend', reportView)
      map.on('click', (e) => {
        const tool = latest.current.onMapTool
        if (tool) tool([e.lngLat.lng, e.lngLat.lat])
        else latest.current.onSelect(pick(map, e))
      })
      enableAreaSelect(map, () => Boolean(latest.current.areaMode), (s) => latest.current.onSelect(s))
      for (const id of CLICKABLE) {
        map.on('mouseenter', id, () => (map.getCanvas().style.cursor = 'pointer'))
        map.on('mouseleave', id, () => (map.getCanvas().style.cursor = ''))
      }

      for (const f of latest.current.city.features) {
        const p = f.properties
        const at = p.label ?? (p.kind === 'bridge' ? midpoint(f.geometry as LineString) : undefined)
        if (!at) continue
        const el = document.createElement('div')
        el.className = `map-label map-label--${p.kind}`
        el.textContent = p.name
        markers.push(new maplibregl.Marker({ element: el }).setLngLat(at).addTo(map))
      }
    })

    return () => {
      cancelled = true
      markers.forEach((m) => m.remove())
      mapRef.current?.remove()
      mapRef.current = null
    }
  }, [])

  // Theme swap: reload the basemap, our layers are re-added on 'style.load'.
  const firstTheme = useRef(props.theme)
  useEffect(() => {
    const map = mapRef.current
    if (!map || props.theme === firstTheme.current) return
    firstTheme.current = props.theme
    resolveStyle(props.theme, latest.current.daylight).then(({ style, online }) => {
      props.onOnlineChange(online)
      overlayRef.current?.setProps({ layers: [] })
      map.setStyle(style, { diff: false })
    })
  }, [props.theme])

  useEffect(() => {
    const map = mapRef.current
    for (const id of [LAYER.twin, LAYER.district]) if (map?.getLayer(id)) map.setPaintProperty(id, 'fill-extrusion-color', buildingColor(props.mode, props.theme))
  }, [props.mode, props.theme])

  // Scenarios change building metrics (and add buildings): only the changed ones are written.
  useEffect(() => {
    const map = mapRef.current
    if (map?.getSource(SRC.buildings)) setBuildingMetrics(map, props.buildings, shownMetrics.current)
  }, [props.buildings])

  useEffect(() => {
    const map = mapRef.current
    if (map?.getSource(SRC.district)) setDistrict(map, props.district)
  }, [props.district])

  useEffect(() => {
    const map = mapRef.current
    const c = props.camera
    if (!map || !c) return
    const s = latest.current.selection
    const target: [number, number] =
      s?.kind === 'building' && s.source === 'twin' ? s.building.c : (map.getCenter().toArray() as [number, number])
    if (c.kind === 'top') map.easeTo({ pitch: 0, bearing: 0, duration: 1200 })
    if (c.kind === 'tilt') map.easeTo({ pitch: 60, duration: 1200 })
    if (c.kind === 'street') map.easeTo({ center: target, zoom: 18.2, pitch: 82, duration: 1800 })
    if (c.kind !== 'orbit') return

    // Orbit around the selected building (or the view centre) until the user takes the camera.
    let frame = 0
    const stop = () => cancelAnimationFrame(frame)
    map.easeTo({ center: target, zoom: Math.max(map.getZoom(), 17), pitch: 65, duration: 1200 })
    map.once('moveend', () => {
      const spin = () => {
        map.setBearing(map.getBearing() + 0.2)
        frame = requestAnimationFrame(spin)
      }
      frame = requestAnimationFrame(spin)
    })
    const container = map.getCanvasContainer()
    for (const ev of ['mousedown', 'wheel', 'touchstart'] as const) container.addEventListener(ev, stop, { once: true })
    return stop
  }, [props.camera?.key])

  useEffect(() => {
    const canvas = mapRef.current?.getCanvas()
    if (canvas) canvas.style.cursor = props.onMapTool ? 'crosshair' : ''
  }, [Boolean(props.onMapTool)])

  useEffect(() => {
    const f = props.focus
    if (f) mapRef.current?.flyTo({ center: f.center, zoom: f.zoom, pitch: f.pitch, bearing: f.bearing, duration: 2200 })
  }, [props.focus?.key])

  useEffect(() => {
    const map = mapRef.current
    if (map?.getLayer(LAYER.twin)) setBuildingSource(map, props.source)
  }, [props.source])

  useEffect(() => {
    const map = mapRef.current
    if (!map?.getLayer(LAYER.twin)) return
    for (const [g, v] of Object.entries(props.groups)) setLayerGroupVisible(map, g as keyof LayerGroups, v)
  }, [props.groups])

  const prevSelection = useRef<Selection>(null)
  useEffect(() => {
    const map = mapRef.current
    if (map?.getLayer(LAYER.twin)) applySelection(map, props.selection, prevSelection.current)
    prevSelection.current = props.selection
    const at = props.selection && 'at' in props.selection ? props.selection.at : undefined
    if (map && at) map.easeTo({ center: at, zoom: Math.max(map.getZoom(), 15.5), duration: 1200 })
  }, [props.selection])

  useEffect(() => {
    const map = mapRef.current
    if (map?.getLayer(LAYER.twin)) setDaylight(map, props.daylight)
  }, [props.daylight])

  useEffect(() => {
    const push = () => {
      if (mapRef.current?.getLayer(LAYER.selection)) overlayRef.current?.setProps({ layers: fresh(latest.current.deckLayers) })
    }
    push()
    if (!props.deckLayers?.some((l) => l instanceof TripsLayer)) return
    // Vehicles move continuously: advance the trips' clock every frame.
    let frame = requestAnimationFrame(function tick() {
      push()
      frame = requestAnimationFrame(tick)
    })
    return () => cancelAnimationFrame(frame)
  }, [props.deckLayers])

  function pick(map: MlMap, e: MapMouseEvent): Selection {
    // Bridges, the chimney, substations and roads are deck.gl layers, picked before MapLibre's.
    const hit = overlayRef.current?.pickObject({ x: e.point.x, y: e.point.y, radius: 4, layerIds: PICKABLE_DECK_LAYERS })
    if (hit?.layer?.id === ROADS_LAYER) return { kind: 'road', edge: (hit.object as { index: number }).index }
    const o = hit?.object as { ref?: string; id?: string } | undefined
    const ref = o?.ref ?? o?.id
    if (ref && cityById.has(ref)) return { kind: 'city', feature: cityById.get(ref)! }

    const layers = CLICKABLE.filter((id) => map.getLayer(id) && map.getLayoutProperty(id, 'visibility') !== 'none')
    const f = map.queryRenderedFeatures(e.point, { layers })[0]
    // LOD 3 roofs and balconies stand outside the MapLibre extrusion: a click on them selects their building,
    // unless MapLibre found a building nearer to the camera.
    const roofHit = overlayRef.current?.pickObject({ x: e.point.x, y: e.point.y, radius: 2, unproject3D: true, layerIds: (latest.current.deckLayers ?? []).map((l) => l.id).filter((id) => id.startsWith(DETAIL_PREFIX)) })
    const roofOf = roofHit?.coordinate && detailBuildingAt(roofHit.layer!.id, [roofHit.coordinate[0], roofHit.coordinate[1]])
    if (roofOf && roofHit?.coordinate) {
      const other = f && (f.layer.id === LAYER.twin || f.layer.id === LAYER.district) ? byId.get(Number(f.id)) : undefined
      // Camera position from deck.gl's viewport (MapLibre does not expose it).
      const deck = (overlayRef.current as unknown as { _deck?: { getViewports(): { cameraPosition: number[]; unprojectPosition(p: number[]): number[] }[] } })._deck
      const vp = deck?.getViewports()[0]
      const cam = vp?.unprojectPosition(vp.cameraPosition)
      const dist = (p: [number, number]) => (cam ? Math.hypot((p[0] - cam[0]) * Math.cos((p[1] * Math.PI) / 180), p[1] - cam[1]) * 111000 : 0)
      const b = byId.get(roofOf.id) ?? roofOf
      if (!other || other.id === b.id || dist(other.c) + 3 > dist([roofHit.coordinate[0], roofHit.coordinate[1]]))
        return { kind: 'building', building: b, source: 'twin' }
    }
    if (!f) return null
    if (f.layer.id === LAYER.twin || f.layer.id === LAYER.district) {
      const b = byId.get(Number(f.id))
      return b ? { kind: 'building', building: b, source: 'twin' } : null
    }
    if (f.layer.id === LAYER.tiles) {
      const poly = polygonAt(f.geometry, [e.lngLat.lng, e.lngLat.lat])
      if (!poly) return null
      const height = Number(f.properties.render_height) || FALLBACK_HEIGHT_M
      const building = fromTileGeometry(Number(f.id ?? 0), height, ringArea(poly.coordinates[0]))
      ;(map.getSource(SRC.selection) as maplibregl.GeoJSONSource).setData({
        type: 'Feature', geometry: poly, properties: { height },
      })
      return { kind: 'building', building, source: 'tiles' }
    }
    const city = cityById.get(String(f.properties.id))
    return city ? { kind: 'city', feature: city } : null
  }

  // inline: maplibre-gl.css sets position: relative on the container, overriding utility classes
  return <div ref={container} style={{ position: 'absolute', inset: 0 }} />
}

/** Drag a box (in area mode, or with Shift) to select every building inside it. */
function enableAreaSelect(map: MlMap, active: () => boolean, onSelect: (s: Selection) => void) {
  map.boxZoom.disable()
  let start: maplibregl.Point | null = null
  let box: HTMLDivElement | null = null
  map.on('mousedown', (e) => {
    if (!active() && !e.originalEvent.shiftKey) return
    e.preventDefault() // keeps MapLibre from panning
    start = e.point
    box = document.createElement('div')
    box.className = 'area-box'
    map.getCanvasContainer().appendChild(box)
  })
  map.on('mousemove', (e) => {
    if (!start || !box) return
    Object.assign(box.style, {
      left: `${Math.min(start.x, e.point.x)}px`, top: `${Math.min(start.y, e.point.y)}px`,
      width: `${Math.abs(e.point.x - start.x)}px`, height: `${Math.abs(e.point.y - start.y)}px`,
    })
  })
  map.on('mouseup', (e) => {
    if (!start || !box) return
    box.remove()
    const [a, b] = [start, e.point]
    start = box = null
    if (Math.abs(a.x - b.x) < 6 || Math.abs(a.y - b.y) < 6) return
    const layers = [LAYER.twin, LAYER.district].filter((id) => map.getLayer(id))
    const found = map.queryRenderedFeatures([[Math.min(a.x, b.x), Math.min(a.y, b.y)], [Math.max(a.x, b.x), Math.max(a.y, b.y)]], { layers })
    const ids = [...new Set(found.map((f) => Number(f.id)))]
    const ring = [[a.x, a.y], [b.x, a.y], [b.x, b.y], [a.x, b.y], [a.x, a.y]].map(
      ([x, y]) => map.unproject([x, y]).toArray() as [number, number],
    )
    onSelect({ kind: 'area', ids, ring })
  })
}

/** Map features highlighted for a selection. */
function highlighted(s: Selection) {
  if (s?.kind === 'area') return s.ids.map(buildingTarget)
  if (s?.kind === 'building' && s.source === 'twin') return [buildingTarget(s.building.id)]
  if (s?.kind === 'city') return [{ source: SRC.city, id: s.feature.id }]
  return []
}

function applySelection(map: MlMap, next: Selection, prev: Selection) {
  // Clear first: the previous and next selection may share features.
  for (const t of highlighted(prev)) map.setFeatureState(t, { selected: false })
  for (const t of highlighted(next)) map.setFeatureState(t, { selected: true })
  if (!(next?.kind === 'building' && next.source === 'tiles')) {
    ;(map.getSource(SRC.selection) as maplibregl.GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features: [] })
  }
}

// A deck layer instance can't be re-added once deck has finalised it (we clear layers on every
// style swap), so deck always receives fresh clones; it still diffs them by id.
const fresh = (layers?: Layer[]) =>
  (layers ?? []).map((l) => (l instanceof TripsLayer ? l.clone({ currentTime: tripTime() }) : l.clone({})))

const midpoint = (line: LineString): [number, number] => {
  const c = line.coordinates
  const [a, b] = [c[0], c[c.length - 1]]
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
}

