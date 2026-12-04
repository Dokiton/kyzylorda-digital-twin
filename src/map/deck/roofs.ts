// Pitched roofs of buildings rebuilt from photos (AI reconstruction). The footprint's minimum-area
// rectangle carries the roof; flat roofs need nothing, the extrusion already ends flat.
import { SimpleMeshLayer, type SimpleMeshLayerProps } from '@deck.gl/mesh-layers'
import type { Reconstruction, RoofShape } from '../../ai/reconstruct'
import type { Building } from '../../types'
import type { MeshData } from './meshes'
import { LAYER } from '../layers'

export type V3 = [number, number, number]
type Interleaved = { beforeId?: string }

const DEFAULT_ROOF: Partial<Record<RoofShape, string>> = { gabled: '#8c5a45', hipped: '#8c5a45', pyramidal: '#6b7280', skillion: '#6b7280', dome: '#9ca3af' }

export interface Roof {
  id: number
  position: [number, number]
  mesh: MeshData
  color: [number, number, number, number]
}

const hex = (s: string | undefined, fallback: string): [number, number, number, number] => {
  const m = /^#?([0-9a-f]{6})$/i.exec(s ?? '') ?? /^#?([0-9a-f]{6})$/i.exec(fallback)!
  const v = parseInt(m[1], 16)
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255, 255]
}

/** Minimum-area rectangle of a ring given in metres: centre, long axis u, half-length l, half-width w. */
export function rectangle(pts: [number, number][]) {
  let best: { c: [number, number]; u: [number, number]; l: number; w: number; area: number } | undefined
  for (let i = 0; i < pts.length - 1; i++) {
    const [dx, dy] = [pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]]
    const len = Math.hypot(dx, dy)
    if (len < 0.5) continue
    let u: [number, number] = [dx / len, dy / len]
    let [a0, a1, b0, b1] = [Infinity, -Infinity, Infinity, -Infinity]
    for (const [x, y] of pts) {
      const a = x * u[0] + y * u[1], b = -x * u[1] + y * u[0]
      ;[a0, a1, b0, b1] = [Math.min(a0, a), Math.max(a1, a), Math.min(b0, b), Math.max(b1, b)]
    }
    const area = (a1 - a0) * (b1 - b0)
    if (best && area >= best.area) continue
    const [ma, mb] = [(a0 + a1) / 2, (b0 + b1) / 2]
    let [l, w] = [(a1 - a0) / 2, (b1 - b0) / 2]
    const c: [number, number] = [ma * u[0] - mb * u[1], ma * u[1] + mb * u[0]]
    if (w > l) {
      ;[l, w] = [w, l]
      u = [-u[1], u[0]]
    }
    best = { c, u, l, w, area }
  }
  return best
}

/** Flat-shaded triangles; each face is turned to face away from `inside`. */
export function meshOf(faces: V3[][], inside: V3): MeshData {
  const p: number[] = [], n: number[] = [], idx: number[] = []
  for (const face of faces) {
    for (let k = 1; k < face.length - 1; k++) {
      let [a, b, c] = [face[0], face[k], face[k + 1]]
      const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
      let nrm: V3 = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]
      const mid = [(a[0] + b[0] + c[0]) / 3 - inside[0], (a[1] + b[1] + c[1]) / 3 - inside[1], (a[2] + b[2] + c[2]) / 3 - inside[2]]
      if (nrm[0] * mid[0] + nrm[1] * mid[1] + nrm[2] * mid[2] < 0) {
        ;[b, c] = [c, b]
        nrm = [-nrm[0], -nrm[1], -nrm[2]]
      }
      const len = Math.hypot(...nrm) || 1
      const o = p.length / 3
      for (const v of [a, b, c]) p.push(...v), n.push(nrm[0] / len, nrm[1] / len, nrm[2] / len)
      idx.push(o, o + 1, o + 2)
    }
  }
  return {
    attributes: { positions: { value: new Float32Array(p), size: 3 }, normals: { value: new Float32Array(n), size: 3 } },
    indices: { value: new Uint32Array(idx), size: 1 },
  }
}

export function roofMesh(ringM: [number, number][], wall: number, shape: RoofShape): MeshData | undefined {
  const r = rectangle(ringM)
  if (!r || r.w < 1) return undefined
  const { c, u, l, w } = r
  const v: [number, number] = [-u[1], u[0]]
  const at = (a: number, b: number, z: number): V3 => [c[0] + a * u[0] + b * v[0], c[1] + a * u[1] + b * v[1], z]
  const rise = Math.min(8, Math.max(1.5, w * 0.6)) // ≈30° pitch over the half-width
  const [A, B, C, D] = [at(-l, -w, wall), at(l, -w, wall), at(l, w, wall), at(-l, w, wall)]
  const inside = at(0, 0, wall + rise / 3)
  switch (shape) {
    case 'gabled': {
      const [R1, R2] = [at(-l, 0, wall + rise), at(l, 0, wall + rise)]
      return meshOf([[A, B, R2, R1], [C, D, R1, R2], [B, C, R2], [D, A, R1]], inside)
    }
    case 'hipped': {
      const k = Math.max(0, l - w)
      const [R1, R2] = [at(-k, 0, wall + rise), at(k, 0, wall + rise)]
      return meshOf([[A, B, R2, R1], [C, D, R1, R2], [B, C, R2], [D, A, R1]], inside)
    }
    case 'pyramidal':
    case 'dome': {
      const P = at(0, 0, wall + Math.min(10, rise * (shape === 'dome' ? 1.4 : 1.2)))
      return meshOf([[A, B, P], [B, C, P], [C, D, P], [D, A, P]], at(0, 0, wall + 0.1))
    }
    case 'skillion': {
      const [C2, D2] = [at(l, w, wall + rise), at(-l, w, wall + rise)]
      return meshOf([[A, B, C2, D2], [B, C, C2], [A, D2, D], [C, D, D2, C2]], inside)
    }
    default:
      return undefined
  }
}

const meshes = new Map<string, MeshData | undefined>()

/** Roofs for reconstructed buildings with a pitched roof and a known footprint. */
export function roofsFor(recon: Record<number, Reconstruction>, byId: Map<number, Building>): Roof[] {
  const out: Roof[] = []
  for (const r of Object.values(recon)) {
    const b = byId.get(r.id)
    if (!b || !r.ring || r.status === 'insufficient' || r.roof_shape === 'flat' || r.roof_shape === 'unknown') continue
    const pts = r.ring.slice(0, -1)
    const position: [number, number] = [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length]
    const kx = 111320 * Math.cos((position[1] * Math.PI) / 180)
    const key = `${r.id}:${r.date}:${b.height}`
    if (!meshes.has(key)) {
      const ringM = r.ring.map(([x, y]) => [(x - position[0]) * kx, (y - position[1]) * 110540] as [number, number])
      meshes.set(key, roofMesh(ringM, b.height, r.roof_shape))
    }
    const mesh = meshes.get(key)
    if (mesh) out.push({ id: r.id, position, mesh, color: hex(r.roof_color, DEFAULT_ROOF[r.roof_shape] ?? '#8c5a45') })
  }
  return out
}

export function roofLayers(roofs: Roof[]) {
  return roofs.map((roof) => {
    const props: SimpleMeshLayerProps<Roof> & Interleaved = {
      id: `roof-${roof.id}`,
      data: [roof],
      mesh: roof.mesh,
      getPosition: (d) => d.position,
      getColor: (d) => d.color,
      material: { ambient: 0.55, diffuse: 0.6, shininess: 16, specularColor: [40, 40, 40] },
      parameters: { cullMode: 'none' },
      beforeId: LAYER.selection,
    }
    return new SimpleMeshLayer(props)
  })
}
