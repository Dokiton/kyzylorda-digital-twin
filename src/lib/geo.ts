import type { Geometry, Polygon, Position } from 'geojson'

const MY = 110540
const mx = (lat: number) => 111320 * Math.cos((lat * Math.PI) / 180)

export function ringArea(ring: Position[]): number {
  let s = 0
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) s += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1])
  return Math.abs(s / 2) * mx(ring[0][1]) * MY
}

export function inRing([x, y]: Position, ring: Position[]): boolean {
  let c = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c
  }
  return c
}

/** Tile buildings come merged into MultiPolygons: pick the part under the cursor. */
export function polygonAt(geometry: Geometry, point: Position): Polygon | null {
  const parts =
    geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.type === 'MultiPolygon' ? geometry.coordinates : []
  const hit = parts.find((p) => inRing(point, p[0])) ?? parts[0]
  return hit ? { type: 'Polygon', coordinates: hit } : null
}

const MX_CITY = mx(44.85)

/** Distance in metres from a point to a polyline (equirectangular, city scale). */
export function distanceToLine(p: Position, line: Position[]): number {
  let best = Infinity
  for (let i = 1; i < line.length; i++) {
    const [x, y] = [p[0] * MX_CITY, p[1] * MY]
    const [x1, y1, x2, y2] = [line[i - 1][0] * MX_CITY, line[i - 1][1] * MY, line[i][0] * MX_CITY, line[i][1] * MY]
    const [dx, dy] = [x2 - x1, y2 - y1]
    const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy || 1)))
    best = Math.min(best, Math.hypot(x - x1 - t * dx, y - y1 - t * dy))
  }
  return best
}

/** Offset a lng/lat point by metres east and north. */
export const offsetM = (p: Position, east: number, north: number): [number, number] => [p[0] + east / MX_CITY, p[1] + north / MY]
