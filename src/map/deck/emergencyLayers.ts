import { PathLayer, ScatterplotLayer, SolidPolygonLayer, type PathLayerProps, type ScatterplotLayerProps, type SolidPolygonLayerProps } from '@deck.gl/layers'
import type { Theme } from '../../config'
import { metres, type LngLat } from '../../lib/network'
import type { Trip } from '../../lib/traffic'
import { ASSEMBLY_CAPACITY, type DriveRoute, type EmergencyResult, type EvacRoute, type Facility, type FacilityKind, type Profile } from '../../sim/emergency'
import { ON_GROUND, TRIP_LOOP_S, rgba, tripsLayer } from './infraLayers'
import type { Rgba } from './landmarks'

type Interleaved = { beforeId?: string }

// Map colours of the emergency module; the panel legend repeats them with labels.
export const EMERGENCY_COLORS = {
  zone: '#dc3c3d',
  walk: '#00b894',
  reduced: '#9887ef',
  rescue: '#338ced',
  alternative: '#9dc8f7',
  hospital: '#e24d8b',
  blocked: '#dc3c3d',
}
export const FACILITY_COLOR: Record<FacilityKind, string> = {
  fire: '#dc3c3d',
  hospital: '#efefef',
  clinic: '#efefef',
  ambulance: '#efefef',
  police: '#6a4ce2',
  assembly: '#0aac23',
  open_space: '#0aac23',
}
const OVERLOADED = '#f18a59'
const EVACUEES_PER_DOT = 15

export interface EmergencyView {
  result?: EmergencyResult
  profile: Profile
  blockedPaths: LngLat[][]
  facilities: Facility[]
}

/** Moving dots for evacuees, at walking pace along their routes. */
function evacueeTrips(routes: EvacRoute[], speed: number): Trip[] {
  const trips: Trip[] = []
  routes.forEach((r, i) => {
    const dots = Math.min(30, Math.max(1, Math.round(r.people / EVACUEES_PER_DOT)))
    for (let k = 0; k < dots; k++) {
      let t = ((i * 97 + k * 61) % 300) // staggered departures over five minutes
      const timestamps = r.path.map((p, j) => (j ? (t += metres(r.path[j - 1], p) / speed) : t))
      trips.push({ path: r.path.map((p) => [p[0], p[1], 1.5]), timestamps })
      if (t > TRIP_LOOP_S) trips.push({ path: trips.at(-1)!.path, timestamps: timestamps.map((s) => s - TRIP_LOOP_S) })
    }
  })
  return trips
}

function route<T extends { path: LngLat[] }>(id: string, data: T[], color: string, width: number | ((d: T) => number)) {
  const props: PathLayerProps<T> & Interleaved = {
    id,
    data,
    getPath: (d) => d.path,
    getColor: rgba(color, 220),
    getWidth: width,
    widthUnits: 'pixels',
    capRounded: true,
    jointRounded: true,
    ...ON_GROUND,
  }
  return new PathLayer<T>(props)
}

export function emergencyLayers(v: EmergencyView, theme: Theme) {
  const layers = []
  const r = v.result

  if (r) {
    const zone: SolidPolygonLayerProps<LngLat[]> & Interleaved = {
      id: 'emergency-zone',
      data: [r.zone, r.core],
      getPolygon: (d) => d,
      getFillColor: (d) => rgba(EMERGENCY_COLORS.zone, d === r.core ? 110 : 45),
      ...ON_GROUND,
    }
    layers.push(new SolidPolygonLayer(zone))
    const evac = r.evacuation[v.profile].routes
    const color = EMERGENCY_COLORS[v.profile]
    layers.push(route('evacuation-routes', evac, color, (d) => Math.min(9, 2 + Math.sqrt(d.people) / 4)))
    layers.push(tripsLayer(evacueeTrips(evac, v.profile === 'walk' ? 1.2 : 0.6), theme, 'evacuees', rgba(color)))
    const drives: [DriveRoute | undefined, string, number][] = [
      [r.alternative, EMERGENCY_COLORS.alternative, 4],
      [r.hospital, EMERGENCY_COLORS.hospital, 4],
      [r.rescue, EMERGENCY_COLORS.rescue, 7],
    ]
    drives.forEach(([d, c, w], i) => d && layers.push(route(`emergency-drive-${i}`, [d], c, w)))
  }
  if (v.blockedPaths.length) layers.push(route('blocked-streets', v.blockedPaths.map((path) => ({ path })), EMERGENCY_COLORS.blocked, 6))

  const arrivals = r?.arrivals
  const shown = v.facilities.filter((f) => f.kind !== 'open_space' || arrivals?.has(f.id))
  const facilities: ScatterplotLayerProps<Facility> & Interleaved = {
    id: 'emergency-facilities',
    data: shown,
    getPosition: (f) => f.at,
    getRadius: (f) => (f.kind === 'open_space' || f.kind === 'assembly' ? 9 : 7),
    radiusUnits: 'pixels',
    getFillColor: (f) => rgba((arrivals?.get(f.id) ?? 0) > ASSEMBLY_CAPACITY ? OVERLOADED : FACILITY_COLOR[f.kind]),
    getLineColor: [25, 25, 25],
    lineWidthMinPixels: 2,
    stroked: true,
    billboard: true,
    updateTriggers: { getFillColor: [arrivals] },
    beforeId: ON_GROUND.beforeId,
  }
  layers.push(new ScatterplotLayer(facilities))

  if (r) {
    const marker: ScatterplotLayerProps<LngLat> & Interleaved = {
      id: 'incident',
      data: [r.incident.at],
      getPosition: (d) => d,
      getRadius: 12,
      radiusUnits: 'pixels',
      getFillColor: rgba('#fbb315') as Rgba,
      getLineColor: [25, 25, 25],
      lineWidthMinPixels: 3,
      stroked: true,
      billboard: true,
      beforeId: ON_GROUND.beforeId,
    }
    layers.push(new ScatterplotLayer(marker))
  }
  return layers
}
