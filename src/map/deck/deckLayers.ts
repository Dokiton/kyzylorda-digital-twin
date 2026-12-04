import type { Layer } from '@deck.gl/core'
import type { Position } from 'geojson'
import { SimpleMeshLayer, type SimpleMeshLayerProps } from '@deck.gl/mesh-layers'
import type { Daylight, Theme } from '../../config'
import type { EnergyModel } from '../../lib/energy'
import type { TrafficModel, Trip } from '../../lib/traffic'
import type { WaterModel } from '../../lib/water'
import type { BuildingSource, CityFC, CityKpi, ColorMode } from '../../types'
import { detailLayers, type DetailGroup } from './details'
import type { LayerGroups } from '../MapView'
import { LAYER } from '../layers'
import { ROADS_LAYER, SUBSTATIONS_LAYER, heatLayer, outlineLayer, roadsLayer, substationsLayer, tripsLayer } from './infraLayers'
import { emergencyLayers, type EmergencyView } from './emergencyLayers'
import { landmarkParts, type Closure, type Part, type Rgba } from './landmarks'
import { boxMesh, cylinderMesh, facadeMesh, type Facade, type MeshData } from './meshes'
import { facadeTexture } from './textures'
import { roofLayers, type Roof } from './roofs'
import { monumentLayers } from './monuments'
import { schoolLayers, type SchoolDetails } from './schools'

/** Interleaving prop understood by MapboxOverlay (not exported by @deck.gl/mapbox typings). */
type Interleaved = { beforeId?: string }
type Anchor = { position: [number, number] }

export const PICKABLE_DECK_LAYERS = ['landmark-boxes', 'landmark-cylinders', SUBSTATIONS_LAYER, ROADS_LAYER]

const BOX = boxMesh()
const CYLINDER = cylinderMesh()
const SELECTED: Rgba = [245, 217, 10, 255]

/** LOD 3 detail for one block of the city (or the scenario district) that is near the camera. */
export interface FacadeGroup {
  key: string // stable while the block's geometry is unchanged
  center: [number, number]
  facades: Facade[]
}

// Meshes of the blocks currently in view; blocks that leave the view are dropped from memory.
const facadeMeshes = new Map<string, MeshData>()
function meshesFor(groups: FacadeGroup[]) {
  const keys = new Set(groups.map((g) => g.key))
  for (const k of facadeMeshes.keys()) if (!keys.has(k)) facadeMeshes.delete(k)
  for (const g of groups) if (!facadeMeshes.has(g.key)) facadeMeshes.set(g.key, facadeMesh(g.facades, g.center))
  return groups.map((g) => ({ group: g, mesh: facadeMeshes.get(g.key)! }))
}

interface Params {
  lod3: FacadeGroup[]
  city: CityFC
  kpi: CityKpi
  traffic: TrafficModel
  trips: Trip[]
  energy: EnergyModel
  water: WaterModel
  hour: number
  theme: Theme
  daylight: Daylight
  groups: LayerGroups
  source: BuildingSource
  selectedId?: string
  selectedEdge?: number
  site?: Position[] // outline of a scenario's new district
  area?: Position[] // outline of a selected area
  emergency?: EmergencyView
  closure?: Closure
  roofs?: Roof[] // pitched roofs of buildings rebuilt from photos
  selectedBuilding?: number
  schools?: SchoolDetails
  detail: DetailGroup[] // LOD 3 roofs of the private sector and apartment facades
  mode: ColorMode
  buildings: unknown // identity changes with building metrics
}

export function buildDeckLayers(p: Params): Layer[] {
  const night = p.theme === 'satellite' && p.daylight === 'night'
  const { bridges, chimneys } = landmarkParts(p.city, p.kpi.bridges, p.closure)
  const boxes = p.groups.bridges ? bridges.boxes : []
  const cylinders = [...(p.groups.bridges ? bridges.cylinders : []), ...(p.groups.energy ? chimneys : [])]
  const shade = (d: Part): Rgba => {
    if (d.ref === p.selectedId) return SELECTED
    return night ? [d.color[0] * 0.4, d.color[1] * 0.4, d.color[2] * 0.45, 255] : d.color
  }

  const landmarks = (id: string, data: Part[], mesh: MeshData) => {
    const props: SimpleMeshLayerProps<Part> & Interleaved = {
      id,
      data,
      mesh,
      getPosition: (d) => d.position,
      getTransformMatrix: (d) => d.matrix,
      getColor: shade,
      material: { ambient: 0.45, diffuse: 0.6, shininess: 24, specularColor: [40, 40, 40] },
      pickable: true,
      updateTriggers: { getColor: [p.selectedId, night] },
      beforeId: LAYER.selection,
    }
    return new SimpleMeshLayer(props)
  }

  const layers: Layer[] = []
  if (p.groups.heat) layers.push(heatLayer(p.water.heatCells, p.theme))
  if (p.site) layers.push(outlineLayer('scenario-site', p.site, p.theme))
  if (p.area) layers.push(outlineLayer('selected-area', p.area, p.theme))
  if (p.groups.traffic) layers.push(roadsLayer(p.traffic, p.hour, p.selectedEdge))
  layers.push(landmarks('landmark-boxes', boxes, BOX), landmarks('landmark-cylinders', cylinders, CYLINDER))
  if (p.groups.energy) layers.push(substationsLayer(p.energy, p.hour, p.theme, p.selectedId))
  if (p.groups.traffic) layers.push(tripsLayer(p.trips, p.theme))
  if (p.emergency) layers.push(...emergencyLayers(p.emergency, p.theme))

  if (p.source === 'twin' && p.roofs) layers.push(...roofLayers(p.roofs))
  if (p.source === 'twin') layers.push(...monumentLayers(p.selectedBuilding, night))
  if (p.source === 'twin' && p.schools) layers.push(...schoolLayers(p.schools, p.selectedBuilding, night))

  if (p.source === 'twin' && p.detail.length)
    layers.push(...detailLayers({ groups: p.detail, mode: p.mode, theme: p.theme, night, selected: p.selectedBuilding, stamp: p.buildings }))

  const facadeLight = night ? 'night' : 'day'
  for (const { group, mesh } of p.source === 'twin' ? meshesFor(p.lod3) : []) {
    const props: SimpleMeshLayerProps<Anchor> & Interleaved = {
      id: `facades-${group.key}-${facadeLight}`,
      data: [{ position: group.center }],
      mesh,
      texture: facadeTexture(facadeLight),
      textureParameters: { addressModeU: 'repeat', addressModeV: 'repeat', minFilter: 'linear', magFilter: 'linear', mipmapFilter: 'linear' },
      _instanced: false, // mesh positions are lng/lat deltas from the block centre
      getPosition: (d) => d.position,
      getColor: [255, 255, 255, 255],
      // Night: windows glow on their own, unaffected by the dimmed sun.
      material: night
        ? { ambient: 1, diffuse: 0, shininess: 1, specularColor: [0, 0, 0] }
        : { ambient: 0.7, diffuse: 0.45, shininess: 48, specularColor: [90, 100, 110] },
      parameters: { cullMode: 'back' },
      beforeId: LAYER.selection,
    }
    layers.push(new SimpleMeshLayer(props))
  }
  return layers
}
