import { tone, type Theme } from '../config'
import type { ColorMode, GeometryStatus, TypeGroup } from '../types'

// Validated reference palette (dataviz skill): categorical slots 1–3 + neutral "other",
// one-hue sequential ramps, blue↔red diverging with a gray midpoint.
const BLUE = ['#cce3fd', '#9dc8f7', '#6aabf1', '#338ced', '#2370cd', '#1757ac', '#0e3d7e']
const ORANGE = ['#fde4cf', '#fac39b', '#f7a066', '#f47230', '#d65a1b', '#ad4512', '#80320d']
const AQUA = ['#ccf2ea', '#93e2d1', '#55cfb4', '#00b894', '#00977a', '#00765f', '#005546']
const YELLOW = ['#fdf0c4', '#fbe08a', '#f8cc4d', '#f2a600', '#d28e05', '#a86f04', '#7a5003']

const TYPE_TONES: Record<'light' | 'dark', Record<TypeGroup, string>> = {
  light: { house: '#257de0', apartments: '#f47230', social: '#00b894', other: '#b8b8b8' },
  dark: { house: '#338ced', apartments: '#e76624', social: '#00a888', other: '#6b6b6b' },
}
export const typeColors = (theme: Theme) => TYPE_TONES[tone(theme)]

export const TYPE_LABEL: Record<TypeGroup, string> = {
  house: 'Частный сектор',
  apartments: 'Многоэтажное жильё',
  social: 'Соцобъекты',
  other: 'Прочее нежилое',
}

export const STATUS = { good: '#0aac23', warning: '#fbb315', serious: '#f18a59', critical: '#dc3c3d' } as const
export const statusOf = (load: number): Status =>
  load < 0.6 ? 'good' : load < 0.8 ? 'warning' : load < 0.95 ? 'serious' : 'critical'

export const accent = (theme: Theme) => (theme === 'light' ? '#ec4647' : '#f5d90a')

// "Realistic" materials, as seen from above on imagery: metal/slate/terracotta roofs for low-rise,
// light concrete for blocks, sandstone for public buildings, graphite for industry and the CHP.
export const MATERIALS = {
  roofs: ['#8c5a45', '#6b7280', '#9a6b56'],
  concrete: ['#cbd5e1', '#94a3b8'],
  sandstone: '#e2d9c8',
  graphite: '#475569',
}
export const MATERIAL_LEGEND: [string, string[]][] = [
  ['Частный сектор: металлочерепица, шифер, терракота', MATERIALS.roofs],
  ['Многоэтажки и офисы: светлый бетон', MATERIALS.concrete],
  ['Соц- и административные: песчаник', [MATERIALS.sandstone]],
  ['Промышленность и ТЭЦ: графит', [MATERIALS.graphite]],
]

interface Scale {
  prop: string
  stops: number[]
  colors: (theme: Theme) => string[]
  unit: string
  title: string
}

// Low values lean toward the surface (light: pale, dark: deep) but skip the palest step,
// which disappears on 3D walls against the basemap.
const seq = (ramp: string[]) => (theme: Theme) => (theme === 'light' ? ramp.slice(1) : ramp.slice(1).reverse())

/** Data & Verification: how much of each building's 3D shape is backed by data. */
export const VERIFICATION: Record<GeometryStatus, { color: string; label: string; note: string }> = {
  confirmed: { color: '#0aac23', label: 'Подтверждённая', note: 'этажность или высота указаны в OSM' },
  reconstructed: { color: '#338ced', label: 'Реконструированная', note: 'восстановлена по фотографиям' },
  assumed: { color: '#fbb315', label: 'Предположительная', note: 'тип известен, высота по нормам типа' },
  insufficient: { color: '#7a7a7a', label: 'Недостаточно данных', note: 'нет ни типа, ни этажности' },
  virtual: { color: '#9887ef', label: 'Виртуальная', note: 'объект сценария «Что если»' },
}

export const SCALES: Record<Exclude<ColorMode, 'type' | 'realistic' | 'verified'>, Scale> = {
  height: { prop: 'height', stops: [3, 6, 10, 16, 25, 40], colors: seq(BLUE), unit: 'м', title: 'Высота здания' },
  energy: { prop: 'kw', stops: [0.5, 2, 6, 20, 60, 200], colors: seq(ORANGE), unit: 'кВт', title: 'Базовая электронагрузка' },
  solar: { prop: 'solarKwp', stops: [2, 5, 10, 25, 60, 150], colors: seq(YELLOW), unit: 'кВт пик', title: 'Потенциал СЭС на крыше' },
  water: { prop: 'waterStress', stops: [20, 32, 44, 56, 68, 80], colors: seq(AQUA), unit: 'индекс', title: 'Водный стресс' },
  heat: {
    prop: 'heatTemp',
    stops: [33, 34, 35, 36, 37, 38],
    colors: (theme) =>
      theme === 'light'
        ? ['#1757ac', '#6aabf1', '#d4d4d4', '#f5a3a3', '#ec4647', '#a32223']
        : ['#338ced', '#1b64be', '#383838', '#a33333', '#eb6263', '#f5a3a3'],
    unit: '°C',
    title: 'Тепловой остров (днём, июль)',
  },
}

export const MODE_LABEL: Record<ColorMode, string> = {
  realistic: 'Реалистичный',
  height: 'Высота',
  type: 'Тип застройки',
  verified: 'Достоверность',
  energy: 'Энергонагрузка',
  solar: 'Солнце на крышах',
  water: 'Водный стресс',
  heat: 'Тепловые острова',
}

export type Status = keyof typeof STATUS
export const STATUS_ICON: Record<Status, string> = { good: '●', warning: '▲', serious: '◆', critical: '■' }
export const STATUS_LABEL = {
  traffic: { good: 'Свободно', warning: 'Умеренно', serious: 'Плотно', critical: 'Затор' },
  grid: { good: 'Норма', warning: 'Умеренно', serious: 'Высокая', critical: 'Перегрузка' },
}

/** Piecewise-linear lookup on a scale, for deck.gl layers that need RGB rather than a MapLibre expression. */
export function scaleRgb(stops: number[], colors: string[], v: number): [number, number, number] {
  const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number]
  if (v <= stops[0]) return rgb(colors[0])
  for (let i = 1; i < stops.length; i++) {
    if (v > stops[i]) continue
    const t = (v - stops[i - 1]) / (stops[i] - stops[i - 1])
    const [a, b] = [rgb(colors[i - 1]), rgb(colors[i])]
    return a.map((x, k) => Math.round(x + (b[k] - x) * t)) as [number, number, number]
  }
  return rgb(colors[colors.length - 1])
}

/** Plaster and brick of private houses' walls, seen at LOD 3 once the pitched roof is on top. */
export const HOUSE_WALLS = ['#e7dfcf', '#d9cdb5', '#efe8da']

/**
 * The same colour as buildingColor() gives the extrusion, in RGB, for deck.gl detail meshes;
 * undefined in the realistic mode, where details keep their own materials.
 */
export function buildingRgb(
  b: { cls: string; group: TypeGroup; geo: GeometryStatus } & Record<string, unknown>,
  mode: ColorMode,
  theme: Theme,
): [number, number, number] | undefined {
  const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number]
  if (mode === 'realistic') return undefined
  if (mode === 'type') return rgb(typeColors(theme)[b.group])
  if (mode === 'verified') return rgb(VERIFICATION[b.geo].color)
  const s = SCALES[mode]
  return scaleRgb(s.stops, s.colors(theme), Number(b[s.prop] ?? 0))
}
