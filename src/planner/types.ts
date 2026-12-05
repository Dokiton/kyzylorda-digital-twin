// AI City Planner: data shared by the server pipeline (server/planner) and the page (src/planner).
// Everything here is plain JSON so a project can be stored as one file and sent to the browser as is.

export type LngLat = [number, number]
export type VariantId = 'economy' | 'standard' | 'premium'
export const VARIANT_IDS: VariantId[] = ['economy', 'standard', 'premium']

/**
 * How far a number can be trusted:
 * confirmed — taken from a cited source (URL) or measured from real map data;
 * calculated — computed by the model from the plan and stated norms;
 * assumption — a working value with no confirmed source, to be replaced by an official one or a quote.
 */
export type Trust = 'confirmed' | 'calculated' | 'assumption'

export interface Source {
  title: string
  url?: string
  note?: string
  /** ISO date the data was read */
  accessed?: string
}

/** What the planner understood from the request. */
export interface Brief {
  summary: string
  residents: number
  bank: 'L' | 'R' | 'any'
  /** Free plot search starts here. */
  near: LngLat
  nearLabel: string
  components: string[]
  variants: VariantId[]
  notes: string[]
  /** Who read the request: Claude, Qwen (Alem Plus) or the built-in rule parser. */
  parsedBy: 'claude' | 'qwen' | 'rules'
}

export interface NearbyItem {
  kind: string
  name?: string
  at: LngLat
  distanceM: number
}

/** Real map data around the plot. */
export interface SiteContext {
  center: LngLat
  bank?: 'L' | 'R'
  movedM: number // how far the free plot is from the requested point
  riverM: number
  nearestRoad?: { at: LngLat; distanceM: number; kind: string; name?: string }
  substation?: NearbyItem & { kv?: number }
  chp?: NearbyItem
  schools: NearbyItem[]
  kindergartens: NearbyItem[]
  clinics: NearbyItem[]
  shops: NearbyItem[]
  busStops: NearbyItem[]
  /** Existing buildings within 500 m of the plot centre. */
  buildingsWithin500: number
  sources: Source[]
  /** Which data could not be read (shown in the UI as a limitation). */
  gaps: string[]
}

export type FeatureKind =
  | 'residential' | 'school' | 'kindergarten' | 'shop' | 'clinic' | 'boiler'
  | 'road' | 'parking' | 'park' | 'stop' | 'intersection' | 'site'
  | 'net_water' | 'net_hot' | 'net_heat' | 'net_power' | 'net_sewer' | 'bus_route'

export interface PlanFeature {
  type: 'Feature'
  id: string
  geometry: { type: 'Polygon'; coordinates: LngLat[][] } | { type: 'LineString'; coordinates: LngLat[] } | { type: 'Point'; coordinates: LngLat }
  properties: {
    kind: FeatureKind
    name: string
    floors?: number
    height?: number
    /** Gross floor area, m² */
    gfa?: number
    flats?: number
    residents?: number
    places?: number // school / kindergarten places, parking spaces
    lanes?: number
    widthM?: number
    lengthM?: number
    areaM2?: number
    /** Ground floor given to shops (standard / premium). */
    retailGround?: boolean
    /** The piece connects to an existing network: its route is an assumption until utilities issue technical conditions. */
    connection?: boolean
    note?: string
  }
}

export interface Metric {
  label: string
  value: number
  unit: string
  trust: Trust
  basis: string
}

export interface EstimateLine {
  key: string
  group: 'buildings' | 'roads' | 'parking' | 'water' | 'hot' | 'heat' | 'power' | 'sewer' | 'green' | 'design' | 'logistics' | 'materials'
  label: string
  qty: number
  unit: string
  /** KZT per unit */
  rate: number
  total: number
  trust: Trust
  basis: string
  source?: Source
  /** No confirmed price: a commercial offer must be requested. */
  rfq: boolean
}

export interface Variant {
  id: VariantId
  title: string
  concept: string
  features: PlanFeature[]
  metrics: Record<string, Metric>
  estimate: { lines: EstimateLine[]; total: number; perResidentKzt: number; perM2Kzt: number; contingencyPct: number }
}

/** Unit rate found on the web by Claude, kept only if its URL was really returned by the search. */
export interface ResearchedRate {
  key: string
  value: number
  unit: string
  source: Source
  quote?: string
}

export interface Company {
  name: string
  role: 'developer' | 'contractor' | 'supplier' | 'design' | 'utility'
  services: string
  city?: string
  website?: string
  source: Source
}

export interface Research {
  status: 'done' | 'unavailable' | 'failed'
  message?: string
  rates: ResearchedRate[]
  companies: Company[]
  /** URLs actually returned by web search in this run; anything else was dropped. */
  searched: number
  dropped: number
}

/** One finding of the site-suitability check (relief, flood history, soil, land-use limits). */
export interface TerrainCheck {
  id: string
  label: string
  value: string
  level: 'ok' | 'warn' | 'bad' | 'unknown'
  trust: Trust
  basis: string
}

/** Can the plot be built on: relief, past flooding, soil and land-use limits around it. */
export interface Suitability {
  verdict: 'suitable' | 'caution' | 'unsuitable'
  summary: string
  checks: TerrainCheck[]
  soil?: { wrb: string; wrbOptions: [string, number][]; clayPct?: number; sandPct?: number; siltPct?: number; ph?: number; depth: string }
  elevation?: { min: number; mean: number; max: number; river: number; aboveRiver: number; maxSlopePct: number }
  /** Surveys and approvals needed before design, derived from the findings. */
  surveys: string[]
  sources: Source[]
  /** Whether the plot search skipped flood-prone ground and protection zones. */
  siteFiltered: boolean
}

/** Planner's written conclusion on the variants, by an LLM that only sees the computed numbers. */
export interface Review {
  text: string
  model: string
  /** Numbers in the text that are not found among the computed facts: shown as a warning. */
  untraced: number[]
  /** The estimate changed after the review was written (user's own rates). */
  stale?: boolean
}

export type StageId = 'brief' | 'site' | 'context' | 'terrain' | 'needs' | 'layout' | 'networks' | 'research' | 'estimate' | 'review'
export interface Stage {
  id: StageId
  label: string
  status: 'pending' | 'running' | 'done' | 'skipped' | 'failed'
  note?: string
}

export interface Project {
  id: string
  title: string
  prompt: string
  createdAt: string
  updatedAt: string
  status: 'queued' | 'running' | 'done' | 'failed'
  error?: string
  stages: Stage[]
  brief?: Brief
  site?: SiteContext
  terrain?: Suitability
  variants?: Partial<Record<VariantId, Variant>>
  research?: Research
  review?: Review
  /** Rates the user typed in the estimate panel, KZT per unit, by line key. */
  rateOverrides?: Record<string, number>
}

export type ProjectSummary = Pick<Project, 'id' | 'title' | 'prompt' | 'createdAt' | 'status'> & { residents?: number; totals?: Partial<Record<VariantId, number>> }
