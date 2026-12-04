import type { LineString, Point } from 'geojson'
import type { BridgeLoad, CityFC } from '../../types'
import { STATUS, statusOf } from '../palette'

export type Rgba = [number, number, number, number]
export interface Part {
  ref: string // city feature id, used for picking
  position: [number, number]
  matrix: number[] // column-major model matrix, metres relative to position
  color: Rgba
}

type V3 = [number, number, number]
const M_PER_DEG_LAT = 110540
const mPerDegLng = (lat: number) => 111320 * Math.cos((lat * Math.PI) / 180)
const scale = (v: V3, s: number): V3 => [v[0] * s, v[1] * s, v[2] * s]
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
/** Model matrix mapping the unit mesh's x/y/z axes onto u/v/w, then translating by t. */
const frame = (u: V3, v: V3, w: V3, t: V3) => [...u, 0, ...v, 0, ...w, 0, ...t, 1]

const hex = (h: string, a = 255): Rgba => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16), a]
const CONCRETE: Rgba = [176, 170, 160, 255]
const PIER: Rgba = [150, 146, 138, 255]
const PARAPET: Rgba = [218, 215, 208, 255]

const BRIDGE_WIDTH: Record<string, number> = { 'bridge-central': 24, 'bridge-m32': 14 }
const DECK_THICKNESS = 1.8
const PIER_SPACING = 45
// Gentle hump: 5 m above the banks, 10 m over mid-channel.
const deckTop = (t: number) => 5 + 5 * Math.sin(Math.PI * t)

/** Road surface height of a bridge at a point near it, for vehicles driving over the deck. */
export function deckHeightAt(line: LineString, p: [number, number]) {
  const [a, b] = [line.coordinates[0], line.coordinates[line.coordinates.length - 1]]
  const kx = mPerDegLng(a[1])
  const [dx, dy] = [(b[0] - a[0]) * kx, (b[1] - a[1]) * M_PER_DEG_LAT]
  const t = ((p[0] - a[0]) * kx * dx + (p[1] - a[1]) * M_PER_DEG_LAT * dy) / (dx * dx + dy * dy)
  return deckTop(Math.max(0, Math.min(1, t))) + 0.3
}

const BARRIER_RED: Rgba = [214, 40, 40, 255]
const BARRIER_WHITE: Rgba = [240, 240, 236, 255]
const CLOSED_BAND: Rgba = [96, 96, 96, 255]

/** Lanes closed for repair in a scenario. */
export interface Closure {
  bridge: string
  lanes: number
}

function bridgeParts(id: string, line: LineString, load: number, lanes: number, closedLanes: number) {
  const boxes: Part[] = [], cylinders: Part[] = []
  const [a, b] = [line.coordinates[0], line.coordinates[line.coordinates.length - 1]]
  const kx = mPerDegLng(a[1])
  const [dx, dy] = [(b[0] - a[0]) * kx, (b[1] - a[1]) * M_PER_DEG_LAT]
  const length = Math.hypot(dx, dy)
  const heading = Math.atan2(dy, dx)
  const along: V3 = [Math.cos(heading), Math.sin(heading), 0]
  const across: V3 = [-Math.sin(heading), Math.cos(heading), 0]
  const width = BRIDGE_WIDTH[id] ?? 14
  const at = (t: number): [number, number] => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
  const allClosed = closedLanes >= lanes
  const traffic = allClosed ? CLOSED_BAND : hex(STATUS[statusOf(load)])

  const segments = Math.ceil(length / 20)
  for (let i = 0; i < segments; i++) {
    const [t0, t1] = [i / segments, (i + 1) / segments]
    const [z0, z1] = [deckTop(t0), deckTop(t1)]
    const run = length / segments
    const pitch = Math.atan2(z1 - z0, run)
    const u: V3 = [along[0] * Math.cos(pitch), along[1] * Math.cos(pitch), Math.sin(pitch)]
    const w = cross(u, across)
    const span = run / Math.cos(pitch) + 0.1
    const top = (z0 + z1) / 2
    const position = at((t0 + t1) / 2)
    const part = (offsetAcross: number, z: number, dims: V3, color: Rgba) =>
      boxes.push({
        ref: id,
        position,
        matrix: frame(scale(u, dims[0]), scale(across, dims[1]), scale(w, dims[2]), add(scale(across, offsetAcross), [0, 0, z])),
        color,
      })
    part(0, top - DECK_THICKNESS / 2, [span, width, DECK_THICKNESS], CONCRETE)
    part(0, top + 0.08, [span, width * 0.55, 0.16], traffic)
    for (const side of [-1, 1]) part(side * (width / 2 - 0.2), top + 0.55, [span, 0.4, 1.1], PARAPET)
  }

  const piers = Math.max(1, Math.round(length / PIER_SPACING))
  for (let k = 1; k < piers; k++) {
    const t = k / piers
    const h = deckTop(t) - DECK_THICKNESS
    for (const side of [-1, 1]) {
      const off = scale(across, side * width * 0.28)
      cylinders.push({ ref: id, position: at(t), matrix: frame([2.4, 0, 0], [0, 2.4, 0], [0, 0, h], off), color: PIER })
    }
    boxes.push({
      ref: id,
      position: at(t),
      matrix: frame(scale(along, 3), scale(across, width * 0.9), [0, 0, 1.2], [0, 0, h - 0.6]),
      color: PIER,
    })
  }
  for (const t of [0, 1]) {
    const h = deckTop(t)
    boxes.push({ ref: id, position: at(t), matrix: frame(scale(along, 6), scale(across, width + 1), [0, 0, h], [0, 0, h / 2]), color: PIER })
  }

  // Red-and-white road barriers across the closed lanes at both ends of the span.
  if (closedLanes > 0) {
    const band = width * 0.55
    const closedWidth = (band * Math.min(closedLanes, lanes)) / lanes
    const stripes = Math.max(2, Math.round(closedWidth / 1.5))
    for (const t of [0.06, 0.94]) {
      for (let k = 0; k < stripes; k++) {
        const offset = band / 2 - closedWidth + (closedWidth / stripes) * (k + 0.5)
        boxes.push({
          ref: id,
          position: at(t),
          matrix: frame(scale(along, 0.6), scale(across, closedWidth / stripes), [0, 0, 1.1], add(scale(across, offset), [0, 0, deckTop(t) + 0.55])),
          color: k % 2 ? BARRIER_WHITE : BARRIER_RED,
        })
      }
    }
  }
  return { boxes, cylinders }
}

/** Banded stack with a slight taper: concrete shaft, red-and-white aviation marking on top. */
function chimneyParts(id: string, point: Point, height: number): Part[] {
  const parts: Part[] = []
  const position = point.coordinates as [number, number]
  const bands = 12
  const [rBase, rTop] = [7, 4]
  for (let i = 0; i < bands; i++) {
    const z = (i / bands) * height
    const d = 2 * (rBase + (rTop - rBase) * (i / bands))
    const marked = i >= bands / 2
    const color: Rgba = !marked ? [190, 186, 178, 255] : i % 2 === 0 ? [196, 43, 40, 255] : [238, 236, 230, 255]
    parts.push({ ref: id, position, matrix: frame([d, 0, 0], [0, d, 0], [0, 0, height / bands + 0.05], [0, 0, z]), color })
  }
  const lip = 2 * rTop + 0.8
  parts.push({ ref: id, position, matrix: frame([lip, 0, 0], [0, lip, 0], [0, 0, 1.2], [0, 0, height - 0.6]), color: [55, 55, 58, 255] })
  return parts
}

export function landmarkParts(city: CityFC, loads: BridgeLoad[], closure?: Closure) {
  const bridges = { boxes: [] as Part[], cylinders: [] as Part[] }
  const chimneys: Part[] = []
  for (const f of city.features) {
    const p = f.properties
    if (p.kind === 'bridge') {
      const load = loads.find((l) => l.id === p.id)?.load ?? 0
      const closed = closure?.bridge === p.id ? closure.lanes : 0
      const parts = bridgeParts(p.id, f.geometry as LineString, load, p.lanes ?? 2, closed)
      bridges.boxes.push(...parts.boxes)
      bridges.cylinders.push(...parts.cylinders)
    } else if (p.kind === 'chimney') {
      chimneys.push(...chimneyParts(p.id, f.geometry as Point, p.height ?? 120))
    }
  }
  return { bridges, chimneys }
}
