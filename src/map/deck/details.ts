// LOD 3 detail of ordinary buildings, built procedurally per 1 km block as one vertex-coloured mesh:
// pitched roofs of the private sector (gabled, hipped or pyramidal over the footprint's minimum
// rectangle, picked by the building id) and the facade of apartment blocks (plinth, floor belts,
// glazed loggias, entrance doors with canopies, parapet, stair exits on the roof).
// The shapes follow typical Kazakh designs, not surveys of each house: see heightSource().
import type { Layer } from '@deck.gl/core'
import { SimpleMeshLayer, type SimpleMeshLayerProps } from '@deck.gl/mesh-layers'
import type { Theme } from '../../config'
import { storeyLayout } from '../../lib/model'
import type { Building, ColorMode } from '../../types'
import { LAYER } from '../layers'
import { HOUSE_WALLS, MATERIALS, accent, buildingRgb } from '../palette'
import type { MeshData } from './meshes'
import { rectangle } from './roofs'
import { band } from './schools'

type LngLat = [number, number]
type V3 = number[]
type Rgb = [number, number, number]
type Interleaved = { beforeId?: string }

const MY = 110540
const mx = (lat: number) => 111320 * Math.cos((lat * Math.PI) / 180)

// Kinds of surface. Realistic mode keeps each part's material; a thematic colour (energy, heat…)
// is laid over all of them, shaded per part so the shapes still read.
const ROOF = 0, WALL = 1, TRIM = 2, DARK = 3, GLASS = 4, PLINTH = 5
const SHADE = [1, 1.06, 1.14, 0.55, 0.72, 0.82]

/** One building of a block, with its exact footprint (lng/lat, closed ring). */
export interface DetailItem {
  ring: number[][]
  b: Building
}
export interface DetailGroup {
  key: string // the block; geometry is rebuilt when its buildings' shapes change
  center: LngLat
  items: DetailItem[]
}

/** Which buildings get LOD 3 detail; schools, landmarks and photo reconstructions have their own. */
export const roofed = (b: Building) => (b.cls === 'house' || b.cls === 'aux') && !b.rc && !b.lm && !b.sch && b.height < 12
export const detailed = (b: Building) => b.cls === 'apartments' && !b.lm && !b.sch && b.floors >= 2

const rgb = (h: string): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as Rgb
const pick = <T,>(list: T[], id: number) => list[Math.abs(id) % list.length]
/** Stable pseudo-random 0..999 from a building id and a salt. */
const hash = (id: number, salt = 0) => {
  let h = (Math.abs(id) % 2147483647) ^ (salt * 0x9e3779b1)
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b)
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b)
  return ((h ^ (h >>> 16)) >>> 0) % 1000
}

/** Collects flat-shaded faces in metres around the block centre, with owner and part per vertex. */
class Builder {
  p: number[] = []
  n: number[] = []
  idx: number[] = []
  owner: number[] = []
  part: number[] = []
  base: number[] = []
  private o = 0
  private k = 0
  private c: Rgb = [1, 1, 1]
  set(owner: number, part: number, color: string) {
    ;[this.o, this.k, this.c] = [owner, part, rgb(color)]
    return this
  }
  private vertex(v: V3, nrm: V3) {
    this.p.push(v[0], v[1], v[2])
    this.n.push(nrm[0], nrm[1], nrm[2])
    this.owner.push(this.o)
    this.part.push(this.k)
    this.base.push(...this.c)
  }
  quad(a: V3, b: V3, c: V3, d: V3, nrm: V3) {
    const o = this.p.length / 3
    for (const v of [a, b, c, d]) this.vertex(v, nrm)
    this.idx.push(o, o + 1, o + 2, o, o + 2, o + 3)
  }
  /** Planar polygon; its normal is turned towards `hint`. */
  face(pts: V3[], hint: V3) {
    const [a, b, c] = pts
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
    let nrm = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]
    const len = Math.hypot(nrm[0], nrm[1], nrm[2]) || 1
    nrm = nrm.map((v) => v / len)
    if (nrm[0] * hint[0] + nrm[1] * hint[1] + nrm[2] * hint[2] < 0) nrm = nrm.map((v) => -v)
    const o = this.p.length / 3
    for (const v of pts) this.vertex(v, nrm)
    for (let i = 1; i < pts.length - 1; i++) this.idx.push(o, o + i, o + i + 1)
  }
  /** Box in a wall's frame: t along the wall from `a`, s outwards, z up. The back face is left out. */
  box(a: number[], u: number[], o: number[], t0: number, t1: number, s0: number, s1: number, z0: number, z1: number) {
    const at = (t: number, s: number, z: number): V3 => [a[0] + t * u[0] + s * o[0], a[1] + t * u[1] + s * o[1], z]
    const [ou, oo] = [[u[0], u[1], 0], [o[0], o[1], 0]]
    this.quad(at(t0, s1, z0), at(t1, s1, z0), at(t1, s1, z1), at(t0, s1, z1), oo)
    this.quad(at(t0, s0, z0), at(t0, s1, z0), at(t0, s1, z1), at(t0, s0, z1), [-ou[0], -ou[1], 0])
    this.quad(at(t1, s1, z0), at(t1, s0, z0), at(t1, s0, z1), at(t1, s1, z1), ou)
    this.quad(at(t0, s0, z1), at(t0, s1, z1), at(t1, s1, z1), at(t1, s0, z1), [0, 0, 1])
    this.quad(at(t0, s1, z0), at(t0, s0, z0), at(t1, s0, z0), at(t1, s1, z0), [0, 0, -1])
  }
}

const shoelace = (pts: number[][]) => {
  let a = 0
  for (let i = 0; i < pts.length; i++) a += pts[i][0] * pts[(i + 1) % pts.length][1] - pts[(i + 1) % pts.length][0] * pts[i][1]
  return a / 2
}

/** Pitched roof of a private house or outbuilding; false when the footprint is too far from a rectangle. */
function roof(bld: Builder, owner: number, ring: number[][], b: Building): boolean {
  const r = rectangle(ring as [number, number][])
  if (!r || r.w < 1.2) return false
  const area = Math.abs(shoelace(ring.slice(0, -1)))
  if (area / (4 * r.l * r.w) < 0.7) return false // L- and T-shaped plans keep their flat top

  const house = b.cls === 'house'
  const h = hash(b.id)
  const { c, u, l, w } = r
  const v = [-u[1], u[0]]
  const H = b.height
  const tan = house ? 0.4 + (h % 5) * 0.05 : 0.22 // 22–30° on houses, ~12° on sheds and garages
  const t = Math.min(tan, (house ? 4.5 : 1.5) / w) // ridge at most 4.5 m above the eaves
  const ov = house ? 0.45 : 0.25 // eaves overhang
  const [L, W] = [l + ov, w + ov]
  const ze = H - ov * t
  const zr = H + w * t
  const at = (a: number, s: number, z: number): V3 => [c[0] + a * u[0] + s * v[0], c[1] + a * u[1] + s * v[1], z]
  const side = (s: number): V3 => [s * v[0] * 0.6, s * v[1] * 0.6, 1]
  const end = (s: number): V3 => [s * u[0] * 0.6, s * u[1] * 0.6, 1]

  const square = l / w < 1.3
  const k = h % 10
  const shape = !house ? 'gabled' : square ? (k < 5 ? 'pyramidal' : k < 8 ? 'hipped' : 'gabled') : k < 5 ? 'gabled' : 'hipped'
  const roofColor = pick(MATERIALS.roofs, b.id)
  bld.set(owner, ROOF, roofColor)
  if (shape === 'gabled') {
    bld.face([at(-L, -W, ze), at(L, -W, ze), at(L, 0, zr), at(-L, 0, zr)], side(-1))
    bld.face([at(-L, W, ze), at(L, W, ze), at(L, 0, zr), at(-L, 0, zr)], side(1))
    bld.set(owner, WALL, pick(HOUSE_WALLS, b.id)) // gable ends are wall
    bld.face([at(-l, -w, H), at(-l, w, H), at(-l, 0, zr)], [-u[0], -u[1], 0])
    bld.face([at(l, -w, H), at(l, w, H), at(l, 0, zr)], [u[0], u[1], 0])
  } else if (shape === 'hipped') {
    const kk = Math.max(0, L - W)
    bld.face([at(-L, -W, ze), at(L, -W, ze), at(kk, 0, zr), at(-kk, 0, zr)], side(-1))
    bld.face([at(-L, W, ze), at(L, W, ze), at(kk, 0, zr), at(-kk, 0, zr)], side(1))
    bld.face([at(L, -W, ze), at(L, W, ze), at(kk, 0, zr)], end(1))
    bld.face([at(-L, -W, ze), at(-L, W, ze), at(-kk, 0, zr)], end(-1))
  } else {
    const P = at(0, 0, ze + Math.min(L, W) * t)
    bld.face([at(-L, -W, ze), at(L, -W, ze), P], side(-1))
    bld.face([at(L, -W, ze), at(L, W, ze), P], end(1))
    bld.face([at(L, W, ze), at(-L, W, ze), P], side(1))
    bld.face([at(-L, W, ze), at(-L, -W, ze), P], end(-1))
  }
  // Brick chimney on most houses.
  if (house && h % 3 !== 0 && w > 2.5) {
    const [a, s] = [(h % 2 ? 0.3 : -0.3) * l, 0.35 * w]
    const z0 = H + (w - s) * t - 0.2
    bld.set(owner, PLINTH, '#8a5444').box(at(a, s, 0), u, v, -0.25, 0.25, -0.25, 0.25, z0, Math.max(z0, zr - 0.1) + 0.6)
  }
  return true
}

/** Facade of a multi-storey apartment block. */
function apartment(bld: Builder, owner: number, ring: number[][], b: Building) {
  const { plinth: p, floorH } = storeyLayout(b)
  const H = b.height
  const floors = Math.min(b.floors, Math.floor((H - p) / floorH + 0.01))
  band(bld.set(owner, PLINTH, '#6f7378'), ring, 0.34, 0, p)
  if (floors <= 25) for (let f = 1; f < floors; f++) band(bld.set(owner, TRIM, '#ebe7df'), ring, 0.3, p + f * floorH - 0.09, p + f * floorH + 0.09)
  band(bld.set(owner, TRIM, '#d8d3c9'), ring, 0.36, H - 0.45, H + 0.55) // cornice and parapet

  const pts = ring.slice(0, -1)
  const sign = shoelace(pts) > 0 ? 1 : -1
  const edges = pts.map((a, i) => {
    const e = pts[(i + 1) % pts.length]
    const len = Math.hypot(e[0] - a[0], e[1] - a[1]) || 1
    const u = [(e[0] - a[0]) / len, (e[1] - a[1]) / len]
    return { a, u, o: [sign * u[1], -sign * u[0]], len }
  })
  const longest = edges.reduce((m, e) => (e.len > m.len ? e : m), edges[0])
  const h = hash(b.id, 1)
  const glazedShare = 4 + (h % 6) // of 10 balcony stacks, glazed in by the residents
  const balconyColor = h % 2 ? '#e6e2da' : '#d7dbe0'

  for (const e of edges) {
    if (e.len < 12 || e.len < 0.55 * longest.len) continue
    // Entrances (подъезды) about every 15 m of the longest wall, a stair exit above each on the roof.
    const doors: number[] = []
    if (e === longest) {
      const ne = Math.max(1, Math.round(e.len / 15))
      for (let i = 0; i < ne; i++) doors.push(((i + 0.5) * e.len) / ne)
      const depth = Math.max(...pts.map((q) => -((q[0] - e.a[0]) * e.o[0] + (q[1] - e.a[1]) * e.o[1])))
      const inset = Math.min(depth / 2, 5)
      for (const d of doors) {
        bld.set(owner, DARK, '#3a3f46').box(e.a, e.u, e.o, d - 0.75, d + 0.75, 0.2, 0.36, 0.25, 2.35)
        bld.set(owner, TRIM, '#e9e9e6').box(e.a, e.u, e.o, d - 1.3, d + 1.3, 0.2, 1.6, 2.45, 2.62)
        if (inset > 1.6) bld.set(owner, WALL, '#b9bcc0').box(e.a, e.u, e.o, d - 1.2, d + 1.2, -inset - 1.2, -inset + 1.2, H, H + 2.2)
      }
    }
    // Balcony stacks every 6 m, from the second floor up, skipping the stairwells above the doors.
    const nb = Math.floor((e.len - 3) / 6)
    for (let k = 0; k < nb; k++) {
      const t = (e.len - (nb - 1) * 6) / 2 + k * 6
      if (doors.some((d) => Math.abs(d - t) < 3.2)) continue
      const glazed = hash(b.id, 10 + k) % 10 < glazedShare
      for (let f = 1; f < floors; f++) {
        const z = p + f * floorH
        bld.set(owner, TRIM, balconyColor).box(e.a, e.u, e.o, t - 1.4, t + 1.4, 0.2, 1.3, z - 0.12, z + 1.0)
        if (glazed) bld.set(owner, GLASS, '#5f7385').box(e.a, e.u, e.o, t - 1.35, t + 1.35, 0.2, 1.25, z + 1.0, z + floorH - 0.22)
      }
    }
  }
}

interface Geometry {
  mesh: MeshData // positions in lng/lat deltas from the block centre, z in metres
  owner: Uint32Array
  part: Uint8Array
  base: Float32Array
  items: DetailItem[]
}

function build(g: DetailGroup): Geometry | undefined {
  const [kx, c] = [mx(g.center[1]), g.center]
  const bld = new Builder()
  const items: DetailItem[] = []
  for (const it of g.items) {
    const ringM = it.ring.map(([x, y]) => [(x - c[0]) * kx, (y - c[1]) * MY])
    const owner = items.length
    if (roofed(it.b) ? roof(bld, owner, ringM, it.b) : detailed(it.b) ? (apartment(bld, owner, ringM, it.b), true) : false) items.push(it)
  }
  if (!bld.idx.length) return undefined
  const pos = new Float32Array(bld.p.length)
  for (let i = 0; i < bld.p.length; i += 3) [pos[i], pos[i + 1], pos[i + 2]] = [bld.p[i] / kx, bld.p[i + 1] / MY, bld.p[i + 2]]
  const base = new Float32Array(bld.base)
  return {
    mesh: {
      attributes: {
        positions: { value: pos, size: 3 },
        normals: { value: new Float32Array(bld.n), size: 3 },
        colors: { value: base, size: 3 },
      },
      indices: { value: new Uint32Array(bld.idx), size: 1 },
    } as MeshData,
    owner: new Uint32Array(bld.owner),
    part: new Uint8Array(bld.part),
    base,
    items,
  }
}

// Geometry of the blocks in view (dropped when a block leaves it), and its colouring per mode.
const geometries = new Map<string, { sig: string; geo?: Geometry; colored?: { key: string; stamp: unknown; mesh: MeshData } }>()

/** Changes whenever a building of the block changes its shape: class, storeys or height. */
const signature = (g: DetailGroup) => {
  let s = 0
  for (let i = 0; i < g.items.length; i++) {
    const b = g.items[i].b
    s = (s * 31 + Math.round(b.height * 10) * 7 + b.floors + b.cls.length + (b.rc ? 1000 : 0)) % 1e9
  }
  return `${g.items.length}:${s}`
}

function colored(geo: Geometry, mode: ColorMode, theme: Theme, selected: number | undefined): MeshData {
  const sel = selected === undefined ? -1 : geo.items.findIndex((it) => it.b.id === selected)
  if (mode === 'realistic' && sel < 0) return geo.mesh
  const tints = geo.items.map((it, i) => (i === sel ? rgb(accent(theme)).map((v) => v * 255) : buildingRgb(it.b as never, mode, theme)))
  const out = new Float32Array(geo.base.length)
  for (let v = 0; v < geo.owner.length; v++) {
    const tint = tints[geo.owner[v]]
    for (let k = 0; k < 3; k++) out[v * 3 + k] = tint ? Math.min(1, (tint[k] / 255) * SHADE[geo.part[v]]) : geo.base[v * 3 + k]
  }
  return { ...geo.mesh, attributes: { ...geo.mesh.attributes, colors: { value: out, size: 3 } } } as MeshData
}

export interface DetailParams {
  groups: DetailGroup[]
  mode: ColorMode
  theme: Theme
  night: boolean
  selected?: number
  stamp: unknown // changes when building metrics change (thematic colours follow them)
}

export function detailLayers(p: DetailParams): Layer[] {
  const keys = new Set(p.groups.map((g) => g.key))
  for (const k of geometries.keys()) if (!keys.has(k)) geometries.delete(k)
  const layers: Layer[] = []
  for (const g of p.groups) {
    const sig = signature(g)
    let entry = geometries.get(g.key)
    if (!entry || entry.sig !== sig) geometries.set(g.key, (entry = { sig, geo: build(g) }))
    const geo = entry.geo
    if (!geo) continue
    const inBlock = p.selected !== undefined && geo.items.some((it) => it.b.id === p.selected) ? p.selected : undefined
    const ckey = `${p.mode}|${p.theme}|${inBlock}`
    const stamp = p.mode === 'realistic' ? undefined : p.stamp
    if (!entry.colored || entry.colored.key !== ckey || entry.colored.stamp !== stamp)
      entry.colored = { key: ckey, stamp, mesh: colored(geo, p.mode, p.theme, inBlock) }
    const props: SimpleMeshLayerProps<{ position: LngLat }> & Interleaved = {
      id: `${DETAIL_PREFIX}${g.key}`,
      data: [{ position: g.center }],
      mesh: entry.colored.mesh,
      _instanced: false, // mesh positions are lng/lat deltas from the block centre
      getPosition: (d) => d.position,
      getColor: p.night ? [115, 115, 128, 255] : [255, 255, 255, 255],
      material: { ambient: 0.5, diffuse: 0.65, shininess: 18, specularColor: [35, 35, 35] },
      parameters: { cullMode: 'none' },
      pickable: true,
      updateTriggers: { getColor: [p.night] },
      beforeId: LAYER.selection,
    }
    layers.push(new SimpleMeshLayer(props))
  }
  return layers
}

export const DETAIL_PREFIX = 'detail-'

/** Building under a picked point of a detail layer (a roof or a balcony belongs to the nearest footprint). */
export function detailBuildingAt(layerId: string, at: LngLat): Building | undefined {
  const geo = geometries.get(layerId.slice(DETAIL_PREFIX.length))?.geo
  if (!geo) return undefined
  const kx = mx(at[1])
  let best: Building | undefined
  let bestD = 4 // metres: eaves and balconies stick out of the footprint
  for (const it of geo.items) {
    const d = distanceToRing(it.ring, at, kx)
    if (d < bestD) [best, bestD] = [it.b, d]
  }
  return best
}

/** 0 inside the ring, otherwise the distance to its nearest edge, in metres. */
function distanceToRing(ring: number[][], [x, y]: LngLat, kx: number) {
  let inside = false
  let d = Infinity
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = [(ring[j][0] - x) * kx, (ring[j][1] - y) * MY]
    const [bx, by] = [(ring[i][0] - x) * kx, (ring[i][1] - y) * MY]
    if (ay > 0 !== by > 0 && 0 < ((bx - ax) * (0 - ay)) / (by - ay) + ax) inside = !inside
    const [ex, ey] = [bx - ax, by - ay]
    const t = Math.max(0, Math.min(1, -(ax * ex + ay * ey) / (ex * ex + ey * ey || 1)))
    d = Math.min(d, Math.hypot(ax + t * ex, ay + t * ey))
  }
  return inside ? 0 : d
}
