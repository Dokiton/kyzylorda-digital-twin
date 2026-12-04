// Detailed schools: on top of the extruded OSM footprint the twin adds what makes a Kazakh school
// recognisable — dark plinth, white floor bands, a coloured parapet, an entrance block facing the
// nearest main road with a canopy, columns and steps, a flagpole, roof exits and ventilation units.
// The details follow typical designs, not surveys of each school.
import { SimpleMeshLayer, type SimpleMeshLayerProps } from '@deck.gl/mesh-layers'
import { box, cyl } from '../../data/landmarks'
import { schoolStyle } from '../../data/schools'
import type { Building } from '../../types'
import { LAYER } from '../layers'
import type { MeshData } from './meshes'
import { hex, instancesOf, partLayers, type Instances, type PartGroup } from './monuments'

type LngLat = [number, number]
type Interleaved = { beforeId?: string }

const MY = 110540
const mx = (lat: number) => 111320 * Math.cos((lat * Math.PI) / 180)

/** Collects flat-shaded, vertex-coloured faces in metres around one building's centroid. */
class Builder {
  p: number[] = []
  n: number[] = []
  c: number[] = []
  idx: number[] = []
  color = [1, 1, 1]
  quad(a: number[], b: number[], c: number[], d: number[], nrm: number[]) {
    const o = this.p.length / 3
    for (const v of [a, b, c, d]) this.p.push(...v), this.n.push(...nrm), this.c.push(...this.color)
    this.idx.push(o, o + 1, o + 2, o, o + 2, o + 3)
  }
  paint(hexColor: string) {
    this.color = hex(hexColor).slice(0, 3).map((v) => v / 255)
    return this
  }
  mesh(): MeshData {
    return {
      attributes: {
        positions: { value: new Float32Array(this.p), size: 3 },
        normals: { value: new Float32Array(this.n), size: 3 },
        colors: { value: new Float32Array(this.c), size: 3 },
      },
      indices: { value: new Uint32Array(this.idx), size: 1 },
    } as MeshData
  }
}

/** A band around the footprint, `out` metres proud of the wall, from z0 to z1: outer faces and the top. */
export function band(bld: { quad(a: number[], b: number[], c: number[], d: number[], nrm: number[]): void }, ring: number[][], out: number, z0: number, z1: number) {
  const pts = ring.slice(0, -1)
  const n = pts.length
  let area = 0
  for (let i = 0; i < n; i++) area += pts[i][0] * pts[(i + 1) % n][1] - pts[(i + 1) % n][0] * pts[i][1]
  const sign = area > 0 ? 1 : -1 // outward normal of an edge (dx, dy) is sign·(dy, −dx)
  const normal = (i: number) => {
    const [a, b] = [pts[i], pts[(i + 1) % n]]
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
    return [(sign * (b[1] - a[1])) / len, (sign * -(b[0] - a[0])) / len]
  }
  // Offset vertices along the averaged normals of their two edges (mitre, capped).
  const off = pts.map((p, i) => {
    const [n1, n2] = [normal((i - 1 + n) % n), normal(i)]
    let [x, y] = [n1[0] + n2[0], n1[1] + n2[1]]
    const len = Math.hypot(x, y) || 1
    const k = Math.min(2, 1 / Math.max(0.3, (x * n2[0] + y * n2[1]) / len))
    ;[x, y] = [(x / len) * out * k, (y / len) * out * k]
    return [p[0] + x, p[1] + y]
  })
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    const [nx, ny] = normal(i)
    bld.quad([off[i][0], off[i][1], z0], [off[j][0], off[j][1], z0], [off[j][0], off[j][1], z1], [off[i][0], off[i][1], z1], [nx, ny, 0])
    bld.quad([pts[i][0], pts[i][1], z1], [off[i][0], off[i][1], z1], [off[j][0], off[j][1], z1], [pts[j][0], pts[j][1], z1], [0, 0, 1])
    bld.quad([off[i][0], off[i][1], z0], [pts[i][0], pts[i][1], z0], [pts[j][0], pts[j][1], z0], [off[j][0], off[j][1], z0], [0, 0, -1])
  }
}

export interface SchoolDetails {
  // Each school's bands are a mesh around its own centroid: one shared anchor for the whole city
  // would drift by metres, because deck.gl scales mesh offsets linearly.
  bands: { id: number; position: LngLat; mesh: MeshData }[]
  parts: Instances
}

/** Builds the details of every school whose footprint is known. */
export function schoolDetails(schools: Building[], rings: Map<number, LngLat[]>, roadNodes: LngLat[]): SchoolDetails | undefined {
  if (!rings.size) return undefined
  const groups: PartGroup[] = []
  const bands: SchoolDetails['bands'] = []

  for (const b of schools) {
    const ring = rings.get(b.id)
    if (!ring || ring.length < 4) continue
    const style = schoolStyle(b.id)
    const H = b.height
    const floorH = H / Math.max(1, b.floors)
    const anchor = b.c
    const kx = mx(anchor[1])
    const toM = ([x, y]: LngLat) => [(x - anchor[0]) * kx, (y - anchor[1]) * MY]
    const ringM = ring.map(toM)

    const bld = new Builder()
    band(bld.paint('#5f646b'), ringM, 0.18, 0, 0.9) // plinth
    for (let f = 1; f < b.floors; f++) band(bld.paint('#f7f6f2'), ringM, 0.12, f * floorH - 0.15, f * floorH + 0.15) // floor bands
    band(bld.paint(style.accent), ringM, 0.3, H - 0.1, H + 0.9) // parapet
    bands.push({ id: b.id, position: anchor, mesh: bld.mesh() })

    // Entrance on the longest wall facing the nearest main road.
    const c = toM(b.c)
    const road = nearest(b.c, roadNodes)
    const toRoad = road ? normalize([toM(road)[0] - c[0], toM(road)[1] - c[1]]) : [0, -1]
    let best: { mid: number[]; dir: number[]; out: number[]; len: number; score: number } | undefined
    for (let i = 0; i < ringM.length - 1; i++) {
      const [a, e] = [ringM[i], ringM[i + 1]]
      const len = Math.hypot(e[0] - a[0], e[1] - a[1])
      if (len < 8) continue
      const dir = [(e[0] - a[0]) / len, (e[1] - a[1]) / len]
      const mid = [(a[0] + e[0]) / 2, (a[1] + e[1]) / 2]
      let out = [dir[1], -dir[0]]
      if (out[0] * (mid[0] - c[0]) + out[1] * (mid[1] - c[1]) < 0) out = [-out[0], -out[1]]
      const score = len * (0.35 + Math.max(0, out[0] * toRoad[0] + out[1] * toRoad[1]))
      if (!best || score > best.score) best = { mid, dir, out, len, score }
    }
    if (!best) continue
    // Local frame: x along the wall, y outwards. Depth of the building behind the entrance wall:
    const depth = Math.max(...ringM.map((p) => -((p[0] - best!.mid[0]) * best!.out[0] + (p[1] - best!.mid[1]) * best!.out[1])))
    const angle = (Math.atan2(best.out[1], best.out[0]) * 180) / Math.PI - 90
    const center: LngLat = [anchor[0] + best.mid[0] / kx, anchor[1] + best.mid[1] / MY]
    const w = Math.min(10, best.len * 0.4)
    const span = Math.min(best.len / 2 - 3, 10)
    groups.push({
      id: b.id,
      center,
      angle,
      parts: [
        box(0, 1, 0, w, 2.6, H + 1.4, style.accent), // entrance block (risalit)
        box(0, 2.35, H - 1.9, w * 0.7, 0.12, 1, '#1d4f91'), // name plate
        box(0, 2.35, 0.9, w * 0.55, 0.1, 2.3, '#3b4a5a'), // glazed doors
        box(0, 4.6, 3.3, w * 0.9, 4.8, 0.35, '#e8e8e8'), // canopy
        ...[-1, 1].map((s) => cyl(s * w * 0.4, 6.6, 0, 0.4, 3.3, '#f2f2f2', 8)),
        box(0, 4.3, 0, w * 0.7, 3, 0.45, '#9aa0a6'), // steps
        cyl(Math.min(w / 2 + 4, best.len / 2), 9, 0, 0.16, 10, '#cfd3d6', 8), // flagpole
        box(Math.min(w / 2 + 4, best.len / 2) + 0.95, 9, 8.6, 1.8, 0.05, 1.1, '#00afca'), // flag
        box(-span, -Math.min(depth / 2, 8), H, 2.6, 2.6, 2.7, '#b9bcc0'), // stair exit to the roof
        box(span, -Math.min(depth / 2, 10), H, 3.2, 1.8, 1.3, '#8f959b'), // ventilation unit
        box(span * 0.4, -Math.min(depth * 0.7, 13), H, 2, 1.4, 1, '#8f959b'),
      ],
    })
  }

  return { bands, parts: instancesOf(groups) }
}

function nearest(p: LngLat, nodes: LngLat[]): LngLat | undefined {
  let best: LngLat | undefined
  let bestD = Infinity
  for (const q of nodes) {
    const d = (q[0] - p[0]) ** 2 * 0.5 + (q[1] - p[1]) ** 2
    if (d < bestD) [best, bestD] = [q, d]
  }
  return best
}

const normalize = ([x, y]: number[]) => {
  const l = Math.hypot(x, y) || 1
  return [x / l, y / l]
}

export function schoolLayers(d: SchoolDetails, selectedId?: number, night = false) {
  const bands = d.bands.map(({ id, position, mesh }) => {
    // Vertex colours carry the band colours; the instance colour tints them (selection, night).
    const tint: [number, number, number, number] = id === selectedId ? [255, 225, 60, 255] : night ? [115, 115, 128, 255] : [255, 255, 255, 255]
    const props: SimpleMeshLayerProps<{ position: LngLat }> & Interleaved = {
      id: `school-band-${id}`,
      data: [{ position }],
      mesh,
      getPosition: (x) => x.position,
      getColor: tint,
      material: { ambient: 0.55, diffuse: 0.6, shininess: 20, specularColor: [40, 40, 40] },
      parameters: { cullMode: 'none' },
      updateTriggers: { getColor: [selectedId, night] },
      beforeId: LAYER.selection,
    }
    return new SimpleMeshLayer(props)
  })
  return [...bands, ...partLayers('school', d.parts, selectedId, night)]
}
