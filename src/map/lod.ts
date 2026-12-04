// Asset & LOD manager. LOD 1–2 are MapLibre vector tiles (loaded per view, simplified at low zoom,
// cached and evicted by MapLibre itself). LOD 3 detail comes in 1 km blocks of exact footprints,
// loaded only around the camera and dropped again when the camera moves on.
import { DATA_URL } from '../config'

export const LOD_LEVELS = [
  { level: 1, minZoom: 0, label: 'Весь город', detail: 'упрощённые контуры, только крупные здания' },
  { level: 2, minZoom: 13, label: 'Районы', detail: 'все здания, дороги, потоки' },
  { level: 3, minZoom: 15.5, label: 'Отдельные здания', detail: 'точные контуры, фасады с окнами' },
  { level: 4, minZoom: 18, label: 'Помещения', detail: 'нет планов зданий: внутренние помещения не отображаются' },
] as const

export const lodAt = (zoom: number) => [...LOD_LEVELS].reverse().find((l) => zoom >= l.minZoom)!
export const LOD3_ZOOM = LOD_LEVELS[2].minZoom

export interface View {
  zoom: number
  bounds: [number, number, number, number] // west, south, east, north
}

export interface Footprint {
  id: number
  ring: [number, number][]
}

export interface Block {
  key: string
  center: [number, number]
  footprints: Footprint[]
}

const MY = 110540
const MX = 111320 * Math.cos((44.85 * Math.PI) / 180)
const CACHE_BLOCKS = 16

/** Fetches blocks in view, keeps the most recently used ones and forgets the rest. */
export class BlockStore {
  private index: Promise<{ sizeM: number; keys: Set<string> }>
  private cache = new Map<string, Promise<Block>>() // insertion order = recency

  constructor() {
    this.index = fetch(`${DATA_URL.blocks}index.json`)
      .then((r) => r.json() as Promise<{ sizeM: number; blocks: { key: string }[] }>)
      .then((i) => ({ sizeM: i.sizeM, keys: new Set(i.blocks.map((b) => b.key)) }))
  }

  get cached() {
    return this.cache.size
  }

  async inView([w, s, e, n]: View['bounds']): Promise<Block[]> {
    const { sizeM, keys } = await this.index
    const cell = (v: number, m: number) => Math.floor((v * m) / sizeM)
    const wanted: string[] = []
    for (let i = cell(w, MX); i <= cell(e, MX); i++)
      for (let j = cell(s, MY); j <= cell(n, MY); j++) if (keys.has(`${i}_${j}`)) wanted.push(`${i}_${j}`)

    const blocks = await Promise.all(wanted.map((key) => this.get(key, sizeM)))
    while (this.cache.size > Math.max(CACHE_BLOCKS, wanted.length)) this.cache.delete(this.cache.keys().next().value!)
    return blocks
  }

  /** Exact footprint of one building, from the block around its centroid (and the neighbouring ones). */
  async footprint(id: number, c: [number, number]): Promise<[number, number][] | undefined> {
    const d = 300
    const blocks = await this.inView([c[0] - d / MX, c[1] - d / MY, c[0] + d / MX, c[1] + d / MY])
    for (const b of blocks) for (const f of b.footprints) if (f.id === id) return f.ring
    return undefined
  }

  private get(key: string, sizeM: number): Promise<Block> {
    let block = this.cache.get(key)
    if (block) this.cache.delete(key)
    else {
      const [i, j] = key.split('_').map(Number)
      const center: [number, number] = [((i + 0.5) * sizeM) / MX, ((j + 0.5) * sizeM) / MY]
      block = fetch(`${DATA_URL.blocks}${key}.json`)
        .then((r) => r.json() as Promise<[number, [number, number][]][]>)
        .then((items) => ({ key, center, footprints: items.map(([id, ring]) => ({ id, ring })) }))
        .catch((e) => {
          this.cache.delete(key) // retry next time instead of caching the failure
          throw e
        })
    }
    this.cache.set(key, block)
    return block
  }
}
