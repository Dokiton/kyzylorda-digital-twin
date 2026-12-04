import type { Feature, FeatureCollection, LineString, Point, Polygon } from 'geojson'

export type BuildingClass = 'house' | 'apartments' | 'social' | 'commercial' | 'industrial' | 'aux' | 'other'
export type TypeGroup = 'house' | 'apartments' | 'social' | 'other'
export type Bank = 'R' | 'L'

/** Static OSM-derived facts produced by scripts/fetch-osm.mjs */
export interface RawBuilding {
  id: number
  b: string // OSM building=*
  lv?: number // building:levels
  h?: number // height, m
  nm?: string
  am?: string // amenity / shop / office
  a: number // footprint, m²
  z?: Bank
  wd: number // distance to river/canal, m
  dn: number // built-up density of the 100 m cell, 0..1
  c: [number, number] // footprint centroid; the footprint itself streams separately as map tiles
  // AI reconstruction from photos (src/ai/reconstruct.ts), applied on top of OSM:
  rc?: 'reconstructed' | 'assumed' // its status (failed attempts are not applied)
  rp?: number // photos that showed the building
  fc?: string // facade colour, hex
  rf?: string // roof shape
  src?: 'ml' // footprint traced by Microsoft's ML on satellite imagery; OSM does not have this building
  sch?: 1 // school detailed after typical designs (src/data/schools.ts)
  lm?: 1 // landmark with a 3D model rebuilt from public photos (src/data/landmarks.ts)
}

/** How much of a building's 3D shape is backed by data (Data & Verification). */
export type GeometryStatus = 'confirmed' | 'reconstructed' | 'assumed' | 'insufficient' | 'virtual'

export interface BuildingMetrics {
  cls: BuildingClass
  group: TypeGroup
  height: number
  floors: number
  floorArea: number
  residents: number
  kw: number // average electric demand
  potable: number // m³/day
  technical: number // irrigation / technical water, m³/day
  heatTemp: number // summer daytime surface-air temperature, °C
  heatIndex: number // 0..100
  cooling: number // °C removed by scenario greening
  waterStress: number // 0..100
  aryk: boolean // irrigation can come from the canal / aryk network
  solarKwp: number // rooftop PV technical potential
  solarMwh: number // annual yield of that potential
  geo: GeometryStatus
}

export type Building = RawBuilding & BuildingMetrics
/** Scenario buildings carry their footprint with them: they are not in the city's tiles. */
export type DistrictFeature = Feature<Polygon, RawBuilding>

export type CityKind = 'zone' | 'river' | 'canal' | 'bridge' | 'chp' | 'substation' | 'chimney'
export interface CityProps {
  kind: CityKind
  id: string
  name: string
  note?: string
  label?: [number, number]
  lanes?: number
  capacity?: number // vehicles/h
  kv?: number
  height?: number // m, chimneys
}
export type CityFeature = Feature<Polygon | LineString | Point, CityProps>
export type CityFC = FeatureCollection<Polygon | LineString | Point, CityProps>

export type ColorMode = 'realistic' | 'height' | 'type' | 'verified' | 'energy' | 'solar' | 'water' | 'heat'

/** Main road from scripts/fetch-osm.mjs */
export interface RoadProps {
  id: number
  hw: 'trunk' | 'primary' | 'secondary' | 'tertiary'
  ln?: number // lanes
  ow?: 1 // oneway
  nm?: string
  br?: string // id of the Syr Darya bridge this way is on
}
export type RoadFC = FeatureCollection<LineString, RoadProps>
export type BuildingSource = 'twin' | 'tiles'

export interface BridgeLoad {
  id: string
  name: string
  demand: number // vehicles/h, peak hour
  capacity: number
  load: number // 0..1+
  closed?: boolean // all lanes closed in a scenario
}

export interface CityKpi {
  bridgeLoad: number
  bridges: BridgeLoad[]
  gridMw: number
  waterKm3: number // thousand m³/day
  heatTemp: number
  residents: number
  byBank: Record<Bank, { buildings: number; residents: number; mw: number; waterM3: number }>
}

export type Selection =
  | { kind: 'building'; building: Building; source: BuildingSource }
  | { kind: 'city'; feature: CityProps; at?: [number, number] }
  | { kind: 'road'; edge: number; at?: [number, number] } // at: fly there (picked from a list)
  | { kind: 'area'; ids: number[]; ring: [number, number][] } // buildings inside a box drawn on the map
  | null
