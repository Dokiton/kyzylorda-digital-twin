import { PathLayer, ScatterplotLayer, SolidPolygonLayer, type PathLayerProps, type ScatterplotLayerProps, type SolidPolygonLayerProps } from '@deck.gl/layers'
import { TripsLayer, type TripsLayerProps } from '@deck.gl/geo-layers'
import type { LineString, Position } from 'geojson'
import { tone, type Theme } from '../../config'
import { substationLoad, type EnergyModel, type SubstationLoad } from '../../lib/energy'
import { edgeState, sampleTrips, type RoadEdge, type TrafficModel, type Trip } from '../../lib/traffic'
import type { HeatCell } from '../../lib/water'
import type { CityFC } from '../../types'
import { LAYER } from '../layers'
import { SCALES, STATUS, accent, scaleRgb, statusOf } from '../palette'
import { deckHeightAt, type Rgba } from './landmarks'

type Interleaved = { beforeId?: string }

// Drawn over the basemap's roads; 3D buildings in front still hide them through the depth test.
export const ON_GROUND = { beforeId: LAYER.ground }

export const ROADS_LAYER = 'traffic-roads'
export const SUBSTATIONS_LAYER = 'substations'
// Animation clock: a 30-minute window of simulated traffic, played 20× faster than real time.
export const TRIP_LOOP_S = 1800
const TRIP_SPEED = 20
const PEAK_VEHICLES = 1700 // trips sampled per window at the peak hour

export const tripTime = (nowMs = performance.now()) => ((nowMs / 1000) * TRIP_SPEED) % TRIP_LOOP_S

export const rgba = (hex: string, a = 255): Rgba => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16), a]
const SELECTED: Rgba = [245, 217, 10, 255]

/** Vehicles on bridges ride on the 3D deck; everywhere else just above the road. */
export function tripsFor(traffic: TrafficModel, city: CityFC, hour: number): Trip[] {
  const decks = new Map(
    city.features.filter((f) => f.properties.kind === 'bridge').map((f) => [f.properties.id, f.geometry as LineString]),
  )
  const elevate = (e: RoadEdge, p: [number, number]) => {
    const deck = e.road.br ? decks.get(e.road.br) : undefined
    return deck ? deckHeightAt(deck, p) : 1.5
  }
  return sampleTrips(traffic, hour, PEAK_VEHICLES, TRIP_LOOP_S, elevate)
}

export function roadsLayer(traffic: TrafficModel, hour: number, selectedEdge?: number) {
  // Bridge spans are shown by the 3D deck's own traffic band.
  const props: PathLayerProps<RoadEdge> & Interleaved = {
    id: ROADS_LAYER,
    data: traffic.edges.filter((e) => !e.road.br),
    getPath: (e) => e.path,
    getColor: (e) =>
      e.index === selectedEdge ? SELECTED : rgba(STATUS[statusOf(edgeState(traffic, e.index, hour).vc)], 160),
    getWidth: (e) => Math.max(6, Math.sqrt(e.capacity) / 6),
    widthUnits: 'meters',
    widthMinPixels: 1.5,
    capRounded: true,
    jointRounded: true,
    pickable: true,
    updateTriggers: { getColor: [hour, selectedEdge] },
    ...ON_GROUND,
  }
  return new PathLayer<RoadEdge>(props)
}

/** Animated movers (vehicles, evacuees) on the shared clock, see tripTime. */
export function tripsLayer(trips: Trip[], theme: Theme, id = 'traffic-trips', color?: Rgba) {
  const props: TripsLayerProps<Trip> & Interleaved = {
    id,
    data: trips,
    getPath: (d) => d.path,
    getTimestamps: (d) => d.timestamps,
    getColor: color ?? (tone(theme) === 'light' ? [30, 41, 59, 200] : [255, 240, 200, 190]),
    getWidth: 4,
    widthUnits: 'meters',
    widthMinPixels: 1.5,
    widthMaxPixels: 4,
    trailLength: 60,
    fadeTrail: true,
    capRounded: true,
    currentTime: tripTime(),
    ...ON_GROUND,
  }
  return new TripsLayer<Trip>(props)
}

export function substationsLayer(energy: EnergyModel, hour: number, theme: Theme, selectedId?: string) {
  const props: ScatterplotLayerProps<SubstationLoad> & Interleaved = {
    id: SUBSTATIONS_LAYER,
    data: energy.substations,
    getPosition: (s) => s.position,
    getRadius: (s) => (s.kv >= 220 ? 11 : 8),
    radiusUnits: 'pixels',
    getFillColor: (s) => (s.id === selectedId ? SELECTED : rgba(STATUS[statusOf(substationLoad(s, hour, energy))])),
    getLineColor: tone(theme) === 'light' ? [255, 255, 255] : [20, 20, 20],
    lineWidthMinPixels: 2,
    stroked: true,
    billboard: true,
    pickable: true,
    updateTriggers: { getFillColor: [hour, selectedId] },
    beforeId: LAYER.selection,
  }
  return new ScatterplotLayer<SubstationLoad>(props)
}

export function heatLayer(cells: HeatCell[], theme: Theme) {
  const scale = SCALES.heat
  const colors = scale.colors(theme)
  const props: SolidPolygonLayerProps<HeatCell> & Interleaved = {
    id: 'heat-grid',
    data: cells,
    getPolygon: (c) => c.polygon,
    getFillColor: (c) => [...scaleRgb(scale.stops, colors, c.temp), 120] as Rgba,
    updateTriggers: { getFillColor: theme },
    ...ON_GROUND,
  }
  return new SolidPolygonLayer<HeatCell>(props)
}

/** Boundary drawn on the ground: a scenario's new district or a selected area. */
export function outlineLayer(id: string, outline: Position[], theme: Theme) {
  const props: PathLayerProps<Position[]> & Interleaved = {
    id,
    data: [outline],
    getPath: (d) => d as [number, number][],
    getColor: rgba(accent(theme)),
    getWidth: 3,
    widthUnits: 'pixels',
    ...ON_GROUND,
  }
  return new PathLayer<Position[]>(props)
}
