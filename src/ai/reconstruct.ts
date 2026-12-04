// AI Reconstruction: Claude looks at photos of a building, decides which of them show the selected
// building, reads floors, roof and facade, and returns a structured, honestly-labelled estimate.
// The twin applies it to the 3D model as "reconstructed" (or "assumed"/"insufficient"), never "confirmed".
import type Anthropic from '@anthropic-ai/sdk'
import type { CityData } from '../data/loadCity'
import { CLASS_LABEL, enrich } from '../lib/model'
import { VERIFICATION } from '../map/palette'
import type { Building } from '../types'
import { FALLBACK_BETA, MODEL, claude } from './claude'

export type RoofShape = 'flat' | 'gabled' | 'hipped' | 'pyramidal' | 'skillion' | 'dome' | 'unknown'
export type ReconStatus = 'reconstructed' | 'assumed' | 'insufficient'

export const ROOF_LABEL: Record<RoofShape, string> = {
  flat: 'плоская', gabled: 'двускатная', hipped: 'вальмовая', pyramidal: 'шатровая', skillion: 'односкатная', dome: 'купол', unknown: 'не видна',
}
const MATERIALS = ['brick', 'panel', 'concrete', 'plaster', 'glass', 'stone', 'wood', 'metal', 'mixed', 'unknown'] as const
export const MATERIAL_LABEL: Record<(typeof MATERIALS)[number], string> = {
  brick: 'кирпич', panel: 'панели', concrete: 'монолит/бетон', plaster: 'штукатурка', glass: 'стекло', stone: 'камень', wood: 'дерево', metal: 'металл', mixed: 'смешанный', unknown: 'не определён',
}

/** What the model returns (structured output). */
interface ReconResponse {
  photos: { index: number; shows_target: boolean; view: string; note: string }[]
  same_building: boolean
  floors: number
  floors_evidence: string
  wall_height_m: number
  roof_shape: RoofShape
  roof_color: string
  facade_material: (typeof MATERIALS)[number]
  facade_color: string
  windows_per_floor: number
  entrances: number
  elements: string[]
  hidden_parts: string
  neighbor_inference: string
  missing_data: string[]
  alternatives: { floors: number; roof_shape: RoofShape; rationale: string }[]
  confidence: 'high' | 'medium' | 'low'
  status: ReconStatus
  summary: string
}

/** A reconstruction as the twin stores it (localStorage) and applies it to a building. */
export interface Reconstruction extends Omit<ReconResponse, 'photos'> {
  id: number
  date: string
  photoCount: number
  usedPhotos: number
  photos: ReconResponse['photos']
  ring?: [number, number][] // footprint, for drawing the roof
}

export interface Photo {
  name: string
  url: string // object URL for the thumbnail
  media: 'image/jpeg'
  data: string // base64
}

const ROOFS: RoofShape[] = ['flat', 'gabled', 'hipped', 'pyramidal', 'skillion', 'dome', 'unknown']
const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['photos', 'same_building', 'floors', 'floors_evidence', 'wall_height_m', 'roof_shape', 'roof_color', 'facade_material', 'facade_color', 'windows_per_floor', 'entrances', 'elements', 'hidden_parts', 'neighbor_inference', 'missing_data', 'alternatives', 'confidence', 'status', 'summary'],
  properties: {
    photos: {
      type: 'array',
      description: 'One entry per photo, in the order given',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['index', 'shows_target', 'view', 'note'],
        properties: {
          index: { type: 'integer', description: '1-based photo number' },
          shows_target: { type: 'boolean', description: 'Whether this photo shows the target building' },
          view: { type: 'string', enum: ['front', 'side', 'back', 'corner', 'aerial', 'distant', 'detail', 'interior', 'unclear'] },
          note: { type: 'string', description: 'Russian, one sentence: what the photo shows and why it does or does not match' },
        },
      },
    },
    same_building: { type: 'boolean', description: 'All photos that show the target show the same building' },
    floors: { type: 'integer', description: 'Above-ground floors counted on the photos; 0 if they cannot be determined' },
    floors_evidence: { type: 'string', description: 'Russian: how the floors were counted (window rows, balconies, which photo)' },
    wall_height_m: { type: 'number', description: 'Height from ground to the eaves or parapet, metres; 0 if unknown. Excludes a pitched roof.' },
    roof_shape: { type: 'string', enum: ROOFS },
    roof_color: { type: 'string', description: 'Hex colour like #8a3b2c, or empty string if not visible' },
    facade_material: { type: 'string', enum: [...MATERIALS] },
    facade_color: { type: 'string', description: 'Dominant facade hex colour like #d8cdb8, or empty string' },
    windows_per_floor: { type: 'integer', description: 'Windows per floor on the main facade; 0 if unknown' },
    entrances: { type: 'integer', description: 'Visible entrances; 0 if unknown' },
    elements: { type: 'array', items: { type: 'string' }, description: 'Russian: recognised architectural elements (balconies, porch, cornice, signage, ...)' },
    hidden_parts: { type: 'string', description: 'Russian: what is not visible and how it was handled' },
    neighbor_inference: { type: 'string', description: 'Russian: what was taken from neighbouring buildings, or empty string' },
    missing_data: { type: 'array', items: { type: 'string' }, description: 'Russian: data that would be needed to confirm the geometry' },
    alternatives: {
      type: 'array',
      description: 'Other plausible reconstructions when the photos are ambiguous (0–3)',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['floors', 'roof_shape', 'rationale'],
        properties: { floors: { type: 'integer' }, roof_shape: { type: 'string', enum: ROOFS }, rationale: { type: 'string', description: 'Russian' } },
      },
    },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
    status: { type: 'string', enum: ['reconstructed', 'assumed', 'insufficient'] },
    summary: { type: 'string', description: 'Russian, 1–2 sentences for the building card' },
  },
} as const

const SYSTEM = `You reconstruct the 3D shape of one building in Kyzylorda, Kazakhstan, for a city digital twin, from photos supplied by the user.

Rules:
- First decide, photo by photo, whether it shows the target building. Compare with the footprint size and proportions, the mapped type and name, signage, and the surroundings. Photos of other buildings must not influence the target's geometry, except as neighbours.
- Count floors directly from rows of windows, balconies or floor slabs. If the ground floor is clearly taller (shops, lobby), still count it as one floor. Do not count the roof or a technical attic unless it has windows of a full floor.
- Wall height: about 3.0 m per residential floor, 3.3–4.2 m for public and commercial floors, plus a parapet if visible.
- Parts not visible: say so. You may use the listed neighbouring buildings (same block, same series) to fill gaps, and you must say what was taken from them.
- Never present a guess as data. status = "reconstructed" only when the floors and roof of the target are directly visible on at least one photo that clearly shows it. status = "assumed" when the shape relies partly on inference (partial view, neighbours, typical series). status = "insufficient" when no photo clearly shows the target or the floors cannot be read; then floors = 0 and wall_height_m = 0.
- When the evidence is ambiguous, give alternatives.
- All free-text fields are in Russian.`

function context(b: Building, neighbors: Building[], dims?: { length: number; width: number }) {
  const lines = [
    `Target building (OSM way ${b.id}):`,
    `- mapped type: building=${b.b}${b.am ? `, use=${b.am}` : ''}${b.nm ? `, name «${b.nm}»` : ''} → class: ${CLASS_LABEL[b.cls]}`,
    `- footprint area: ${Math.round(b.a)} m²${dims ? `, about ${Math.round(dims.length)} × ${Math.round(dims.width)} m` : ''}`,
    `- current model: ${b.floors} floors, ${b.height.toFixed(1)} m — ${VERIFICATION[b.geo].label} (${VERIFICATION[b.geo].note})`,
    `- location: ${b.z === 'L' ? 'left bank' : b.z === 'R' ? 'right bank' : 'Kyzylorda'}, ${b.c[1].toFixed(5)}, ${b.c[0].toFixed(5)}`,
    'Neighbouring buildings within 150 m (distance, class, floors, status):',
    ...neighbors.map((n) => `- ${Math.round(dist(b.c, n.c))} m: ${n.nm ?? CLASS_LABEL[n.cls]}, ${n.floors} floors, ${VERIFICATION[n.geo].label}`),
  ]
  if (!neighbors.length) lines.push('- none in the model')
  return lines.join('\n')
}

const dist = (a: [number, number], b: [number, number]) =>
  Math.hypot((a[0] - b[0]) * 111320 * Math.cos((a[1] * Math.PI) / 180), (a[1] - b[1]) * 110540)

export function neighborsOf(b: Building, all: Iterable<Building>, radiusM = 150, limit = 12) {
  const out: Building[] = []
  for (const n of all) if (n.id !== b.id && n.id > 0 && dist(b.c, n.c) <= radiusM) out.push(n)
  return out.sort((x, y) => dist(b.c, x.c) - dist(b.c, y.c)).slice(0, limit)
}

/** Length and width of the footprint's minimum-area bounding rectangle, metres. */
export function footprintDims(ring: [number, number][]) {
  const kx = 111320 * Math.cos((ring[0][1] * Math.PI) / 180)
  const pts = ring.map(([x, y]) => [x * kx, y * 110540])
  let best: { length: number; width: number; area: number } | undefined
  for (let i = 0; i < pts.length - 1; i++) {
    const [dx, dy] = [pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]]
    const len = Math.hypot(dx, dy)
    if (len < 0.5) continue
    const [ux, uy] = [dx / len, dy / len]
    let [a0, a1, b0, b1] = [Infinity, -Infinity, Infinity, -Infinity]
    for (const [x, y] of pts) {
      const a = x * ux + y * uy, c = -x * uy + y * ux
      ;[a0, a1, b0, b1] = [Math.min(a0, a), Math.max(a1, a), Math.min(b0, c), Math.max(b1, c)]
    }
    const [l, w] = [a1 - a0, b1 - b0]
    if (!best || l * w < best.area) best = { length: Math.max(l, w), width: Math.min(l, w), area: l * w }
  }
  return best
}

/** Downscales a photo to at most 1568 px (what the model uses anyway) and encodes it as JPEG. */
export async function preparePhoto(file: File): Promise<Photo> {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, 1568 / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  const dataUrl = canvas.toDataURL('image/jpeg', 0.85)
  return { name: file.name, url: dataUrl, media: 'image/jpeg', data: dataUrl.slice(dataUrl.indexOf(',') + 1) }
}

export async function reconstructBuilding(b: Building, neighbors: Building[], photos: Photo[], ring?: [number, number][], signal?: AbortSignal): Promise<Reconstruction> {
  const dims = ring ? footprintDims(ring) : undefined
  const content: Anthropic.Beta.BetaContentBlockParam[] = []
  photos.forEach((p, i) => {
    content.push({ type: 'text', text: `Photo ${i + 1} (${p.name}):` })
    content.push({ type: 'image', source: { type: 'base64', media_type: p.media, data: p.data } })
  })
  content.push({ type: 'text', text: `${context(b, neighbors, dims)}\n\nReconstruct the target building from these ${photos.length} photo(s).` })

  const response = await claude.beta.messages.create(
    {
      model: MODEL,
      max_tokens: 16000,
      system: SYSTEM,
      messages: [{ role: 'user', content }],
      output_config: { effort: 'high', format: { type: 'json_schema', schema: SCHEMA } },
      betas: [FALLBACK_BETA],
      fallbacks: 'default',
    },
    { signal },
  )
  if (response.stop_reason === 'refusal') throw new Error('Модель отказалась анализировать эти фотографии.')
  if (response.stop_reason === 'max_tokens') throw new Error('Ответ модели оборвался, попробуйте меньше фотографий.')
  const text = response.content.find((c) => c.type === 'text')
  if (!text || text.type !== 'text') throw new Error('Модель не вернула результат.')
  const r = JSON.parse(text.text) as ReconResponse

  // Guard the honesty rules on our side too.
  const usedPhotos = r.photos.filter((p) => p.shows_target).length
  let status = r.status
  if (!usedPhotos || r.floors <= 0) status = 'insufficient'
  else if (status === 'reconstructed' && r.confidence === 'low') status = 'assumed'
  const floors = status === 'insufficient' ? 0 : Math.min(60, Math.max(1, Math.round(r.floors)))
  const wall = floors ? (r.wall_height_m > 0 ? Math.min(220, r.wall_height_m) : floors * 3.1) : 0

  return {
    ...r,
    floors,
    wall_height_m: Math.round(wall * 10) / 10,
    status,
    id: b.id,
    date: new Date().toISOString(),
    photoCount: photos.length,
    usedPhotos,
    ring,
  }
}

// --- Persistence --------------------------------------------------------------------------------

const KEY = 'kyzylorda-twin:reconstructions'

export function loadReconstructions(): Record<number, Reconstruction> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<number, Reconstruction>
  } catch {
    return {}
  }
}

export function saveReconstructions(all: Record<number, Reconstruction>) {
  localStorage.setItem(KEY, JSON.stringify(all))
}

/** City data with successful reconstructions applied: floors and wall height from photos, status, facade colour. */
export function withReconstructions(data: CityData, all: Record<number, Reconstruction>): CityData {
  if (!Object.keys(all).length) return data
  return {
    ...data,
    buildings: data.buildings.map((b) => {
      const r = all[b.id]
      // A failed reconstruction leaves the building as OSM describes it; the card still shows the attempt.
      if (!r || r.status === 'insufficient' || r.floors <= 0) return b
      const fc = /^#[0-9a-f]{6}$/i.test(r.facade_color) ? r.facade_color : undefined
      return enrich({ ...b, rc: r.status, rp: r.usedPhotos, fc, rf: r.roof_shape, lv: r.floors, h: r.wall_height_m })
    }),
  }
}
