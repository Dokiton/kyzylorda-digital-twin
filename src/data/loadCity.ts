import { DATA_URL } from '../config'
import type { FeatureCollection, LineString, Point } from 'geojson'
import { enrich } from '../lib/model'
import { prepareEmergency, type Facility, type StreetProps } from '../sim/emergency'
import type { Building, CityFC, RawBuilding, RoadFC } from '../types'

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  return res.json() as Promise<T>
}

export interface CityData {
  buildings: Building[] // attributes only; footprints stream as map tiles
  city: CityFC
  roads: RoadFC
}

/** Street network and emergency facilities: only fetched when the emergency module opens. */
export async function loadEmergencyData() {
  const [streets, facilities] = await Promise.all([
    getJson<FeatureCollection<LineString, StreetProps>>(DATA_URL.streets),
    getJson<FeatureCollection<Point, Omit<Facility, 'at'>>>(DATA_URL.facilities),
  ])
  return prepareEmergency(streets, facilities)
}

export async function loadCityData(): Promise<CityData> {
  const [raw, city, roads] = await Promise.all([
    getJson<RawBuilding[]>(DATA_URL.buildings),
    getJson<CityFC>(DATA_URL.city),
    getJson<RoadFC>(DATA_URL.roads),
  ])
  return { buildings: raw.map((b) => enrich(b)), city, roads }
}
