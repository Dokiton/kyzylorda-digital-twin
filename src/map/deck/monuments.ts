// 3D parts of Kyzylorda's landmarks (src/data/landmarks.ts): domes, drums, minarets, towers and the
// Syr Ana stela, drawn above the extruded OSM footprint. Parts sharing a shape share one mesh layer.
import { SimpleMeshLayer, type SimpleMeshLayerProps } from '@deck.gl/mesh-layers'
import { LANDMARKS, type Landmark, type LandmarkPart } from '../../data/landmarks'
import { LAYER } from '../layers'
import { boxMesh, type MeshData } from './meshes'
import { meshOf, type V3 } from './roofs'

type Interleaved = { beforeId?: string }
type Rgba = [number, number, number, number]

interface Instance {
  id: number // landmark (OSM way)
  position: [number, number]
  matrix: number[]
  color: Rgba
}

/** Surface of revolution, diameter 1 at r = 0.5, from z = 0 to z = 1, flat-shaded. */
function lathe(profile: [number, number][], segments: number, rotate = 0): MeshData {
  const faces: V3[][] = []
  const ring = (r: number, z: number, j: number): V3 => {
    const t = rotate + (j / segments) * 2 * Math.PI
    return [r * Math.cos(t), r * Math.sin(t), z]
  }
  for (let i = 0; i < profile.length - 1; i++) {
    const [[r0, z0], [r1, z1]] = [profile[i], profile[i + 1]]
    for (let j = 0; j < segments; j++) {
      const [a, b, c, d] = [ring(r0, z0, j), ring(r0, z0, j + 1), ring(r1, z1, j + 1), ring(r1, z1, j)]
      if (r1 < 1e-6) faces.push([a, b, c])
      else if (r0 < 1e-6) faces.push([a, c, d])
      else faces.push([a, b, c, d])
    }
  }
  return meshOf(faces, [0, 0, 0])
}

const BOX = boxMesh()
const meshes = new Map<string, MeshData>()

/** Mesh for a shape key: box, cyl8/16/24, cone, dome, pyr (square pyramid), fr:<top/bottom ratio>. */
function meshFor(shape: string): MeshData {
  let m = meshes.get(shape)
  if (m) return m
  if (shape === 'box') m = BOX
  else if (shape.startsWith('cyl')) m = lathe([[0.5, 0], [0.5, 1], [0, 1]], Number(shape.slice(3)))
  else if (shape === 'cone') m = lathe([[0.5, 0], [0, 1]], 16)
  else if (shape === 'pyr') m = lathe([[Math.SQRT1_2, 0], [0, 1]], 4, Math.PI / 4)
  else if (shape === 'dome') {
    // Slightly pointed dome, as on the city's mosques.
    const steps = 10
    m = lathe(Array.from({ length: steps + 1 }, (_, i) => {
      const t = (i / steps) * (Math.PI / 2)
      return [0.5 * Math.cos(t) ** 0.85, Math.sin(t)] as [number, number]
    }), 24)
  } else if (shape.startsWith('fr:')) m = lathe([[0.5, 0], [0.5 * Number(shape.slice(3)), 1], [0, 1]], 24)
  else throw new Error(`Unknown landmark shape ${shape}`)
  meshes.set(shape, m)
  return m
}

export const hex = (s: string): Rgba => {
  const v = parseInt(s.slice(1), 16)
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255, 255]
}

/** A group of parts placed in one local frame: x along `angle`, y to its left, z up. */
export interface PartGroup {
  id: number // building (OSM way) the parts belong to
  center: [number, number]
  angle: number // degrees counter-clockwise from east
  parts: LandmarkPart[]
}

export type Instances = Map<string, Instance[]>

/** Instanced transforms of every part, grouped by mesh shape. */
export function instancesOf(groups: PartGroup[]): Instances {
  const out: Instances = new Map()
  for (const g of groups) {
    const t = (g.angle * Math.PI) / 180
    const [c, s] = [Math.cos(t), Math.sin(t)]
    for (const p of g.parts) {
      const [x, y, z] = p.at
      const [sx, sy, sz] = p.size
      const zc = p.shape === 'box' ? z + sz / 2 : z // the box mesh is centred, the others stand on z = 0
      const matrix = [c * sx, s * sx, 0, 0, -s * sy, c * sy, 0, 0, 0, 0, sz, 0, x * c - y * s, x * s + y * c, zc, 1]
      const list = out.get(p.shape) ?? []
      list.push({ id: g.id, position: g.center, matrix, color: hex(p.color) })
      out.set(p.shape, list)
    }
  }
  return out
}

// Built once: the landmarks are static.
const LANDMARK_PARTS = instancesOf(LANDMARKS.map((l: Landmark) => ({ id: l.id, center: l.center, angle: l.angle, parts: l.parts })))

export function partLayers(prefix: string, instances: Instances, selectedId?: number, night = false) {
  return [...instances.entries()].map(([shape, data]) => {
    const props: SimpleMeshLayerProps<Instance> & Interleaved = {
      id: `${prefix}-${shape}`,
      data,
      mesh: meshFor(shape),
      getPosition: (d) => d.position,
      getTransformMatrix: (d) => d.matrix,
      getColor: (d) => (d.id === selectedId ? [245, 217, 10, 255] : night ? [d.color[0] * 0.45, d.color[1] * 0.45, d.color[2] * 0.5, 255] : d.color),
      material: { ambient: 0.5, diffuse: 0.65, shininess: 40, specularColor: [70, 70, 70] },
      parameters: { cullMode: 'none' },
      updateTriggers: { getColor: [selectedId, night] },
      beforeId: LAYER.selection,
    }
    return new SimpleMeshLayer(props)
  })
}

export const monumentLayers = (selectedId?: number, night = false) => partLayers('monument', LANDMARK_PARTS, selectedId, night)
