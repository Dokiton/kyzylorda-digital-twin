/** An exact footprint with the height it is extruded to. */
export interface Facade {
  id: number
  ring: number[][]
  height: number
  plinth?: number // storeys start above the plinth, `floorH` apart: window rows follow them
  floorH?: number
}
import { FACADE_TILE_M } from './textures'

export interface MeshData {
  attributes: {
    positions: { value: Float32Array; size: 3 }
    normals: { value: Float32Array; size: 3 }
    texCoords?: { value: Float32Array; size: 2 }
  }
  indices: { value: Uint32Array; size: 1 }
}

const mesh = (positions: number[], normals: number[], indices: number[], texCoords?: number[]): MeshData => ({
  attributes: {
    positions: { value: new Float32Array(positions), size: 3 },
    normals: { value: new Float32Array(normals), size: 3 },
    ...(texCoords && { texCoords: { value: new Float32Array(texCoords), size: 2 } }),
  },
  indices: { value: new Uint32Array(indices), size: 1 },
})

/** Unit cube centred on the origin. */
export function boxMesh(): MeshData {
  const faces: [number[], number[], number[]][] = [
    // normal, u axis, v axis (u × v = normal, so faces wind counter-clockwise from outside)
    [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
    [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
    [[0, 1, 0], [0, 0, 1], [1, 0, 0]],
    [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
    [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
    [[0, 0, -1], [0, 1, 0], [1, 0, 0]],
  ]
  const p: number[] = [], n: number[] = [], idx: number[] = []
  faces.forEach(([nrm, u, v], f) => {
    for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      for (let k = 0; k < 3; k++) p.push(0.5 * nrm[k] + 0.5 * su * u[k] + 0.5 * sv * v[k])
      n.push(...nrm)
    }
    const o = f * 4
    idx.push(o, o + 1, o + 2, o, o + 2, o + 3)
  })
  return mesh(p, n, idx)
}

/** Cylinder of diameter 1 from z = 0 to z = 1, with a top cap. */
export function cylinderMesh(segments = 28): MeshData {
  const p: number[] = [], n: number[] = [], idx: number[] = []
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2
    const [c, s] = [Math.cos(a), Math.sin(a)]
    p.push(0.5 * c, 0.5 * s, 0, 0.5 * c, 0.5 * s, 1)
    n.push(c, s, 0, c, s, 0)
  }
  for (let i = 0; i < segments; i++) {
    const o = i * 2
    idx.push(o, o + 2, o + 3, o, o + 3, o + 1)
  }
  const centre = p.length / 3
  p.push(0, 0, 1)
  n.push(0, 0, 1)
  for (let i = 0; i < segments; i++) idx.push(centre, i * 2 + 1, i * 2 + 3)
  return mesh(p, n, idx)
}

const M_PER_DEG_LAT = 110540
const mPerDegLng = (lat: number) => 111320 * Math.cos((lat * Math.PI) / 180)
export const FACADE_MIN_HEIGHT = 6.4 // two storeys and up get windows

/**
 * Window facades for the given multi-storey buildings, as one mesh. Positions are lng/lat
 * deltas from `origin` (deck.gl non-instanced mode) plus z in metres; each wall is pushed
 * 0.25 m outward so it sits just in front of the MapLibre extrusion.
 */
export function facadeMesh(buildings: Facade[], origin: [number, number]): MeshData {
  const p: number[] = [], n: number[] = [], uv: number[] = [], idx: number[] = []
  const OFFSET = 0.25

  for (const b of buildings) {
    if (b.height < FACADE_MIN_HEIGHT) continue
    const ring = b.ring
    const kx = mPerDegLng(ring[0][1])
    let area = 0
    for (let i = 1; i < ring.length; i++) area += (ring[i - 1][0] - ring[i][0]) * (ring[i - 1][1] + ring[i][1])
    const pts = area > 0 ? ring : [...ring].reverse() // counter-clockwise: outward normal is on the right

    const [z0, z1] = [b.plinth ?? 0.3, b.height - 0.2]
    const vScale = b.floorH ? 3.2 / b.floorH : 1 // texture rows are 3.2 m storeys
    let u = (b.id % 8) * 3 // vary the window pattern between buildings
    for (let i = 1; i < pts.length; i++) {
      const [a, c] = [pts[i - 1], pts[i]]
      const dx = (c[0] - a[0]) * kx
      const dy = (c[1] - a[1]) * M_PER_DEG_LAT
      const len = Math.hypot(dx, dy)
      if (len < 2.5) continue
      const [nx, ny] = [dy / len, -dx / len]
      const [ox, oy] = [(nx * OFFSET) / kx, (ny * OFFSET) / M_PER_DEG_LAT]
      const [ax, ay] = [a[0] + ox - origin[0], a[1] + oy - origin[1]]
      const [cx, cy] = [c[0] + ox - origin[0], c[1] + oy - origin[1]]
      const o = p.length / 3
      p.push(ax, ay, z0, cx, cy, z0, cx, cy, z1, ax, ay, z1)
      for (let k = 0; k < 4; k++) n.push(nx, ny, 0)
      const [u0, u1] = [u / FACADE_TILE_M.width, (u + len) / FACADE_TILE_M.width]
      const [v0, v1] = b.floorH ? [0, ((z1 - z0) * vScale) / FACADE_TILE_M.height] : [z0 / FACADE_TILE_M.height, z1 / FACADE_TILE_M.height]
      uv.push(u0, v0, u1, v0, u1, v1, u0, v1)
      idx.push(o, o + 1, o + 2, o, o + 2, o + 3)
      u += len
    }
  }
  return mesh(p, n, idx, uv)
}
