import type { Bank, Building } from '../types'

const CELL_M = 200
export const HOT_C = 37 // daytime surface-air temperature that counts as a heat hotspot
const MY = 110540
const MX = 111320 * Math.cos((44.85 * Math.PI) / 180)

export interface HeatCell {
  polygon: [number, number][]
  temp: number // °C, area-weighted and smoothed over neighbouring cells
}

interface WaterSplit {
  potable: number // m³/day: households and services
  irrigation: number // m³/day: gardens, trees, lawns
  aryk: number // irrigation covered by canals / aryks
  mains: number // irrigation drawn from the drinking-water network
}

export interface WaterModel extends WaterSplit {
  byBank: Record<Bank, WaterSplit>
  heatCells: HeatCell[]
  meanTemp: number
  hotShare: number // share of built footprint above HOT_C
}

const split = (): WaterSplit => ({ potable: 0, irrigation: 0, aryk: 0, mains: 0 })

export function computeWater(buildings: Building[]): WaterModel {
  const total = split()
  const byBank: Record<Bank, WaterSplit> = { R: split(), L: split() }
  const cells = new Map<string, { ix: number; iy: number; t: number; a: number }>()
  let hotArea = 0, area = 0, tempSum = 0

  for (const b of buildings) {
    for (const s of b.z ? [total, byBank[b.z]] : [total]) {
      s.potable += b.potable
      s.irrigation += b.technical
      if (b.aryk) s.aryk += b.technical
      else s.mains += b.technical
    }

    area += b.a
    tempSum += b.heatTemp * b.a
    if (b.heatTemp >= HOT_C) hotArea += b.a

    const [x, y] = b.c
    const [ix, iy] = [Math.floor((x * MX) / CELL_M), Math.floor((y * MY) / CELL_M)]
    const c = cells.get(`${ix}:${iy}`) ?? { ix, iy, t: 0, a: 0 }
    c.t += b.heatTemp * b.a
    c.a += b.a
    cells.set(`${ix}:${iy}`, c)
  }

  const heatCells: HeatCell[] = []
  for (const c of cells.values()) {
    let t = 0, a = 0
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) {
        const n = cells.get(`${c.ix + dx}:${c.iy + dy}`)
        const w = dx || dy ? 0.5 : 1
        if (n) [t, a] = [t + n.t * w, a + n.a * w]
      }
    const [x0, y0] = [(c.ix * CELL_M) / MX, (c.iy * CELL_M) / MY]
    const [x1, y1] = [((c.ix + 1) * CELL_M) / MX, ((c.iy + 1) * CELL_M) / MY]
    heatCells.push({ polygon: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], temp: t / a })
  }

  return { ...total, byBank, heatCells, meanTemp: area ? tempSum / area : 0, hotShare: area ? hotArea / area : 0 }
}
