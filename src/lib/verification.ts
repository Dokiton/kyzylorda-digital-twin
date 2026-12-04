// Data & Verification: what the twin knows, where it comes from, and what it has to make up.
import type { Building, GeometryStatus } from '../types'
import { BIG_HOUSE_M2, STOREY } from './model'

export function statusCounts(buildings: Building[]) {
  const counts: Record<GeometryStatus, number> = { confirmed: 0, reconstructed: 0, assumed: 0, insufficient: 0, virtual: 0 }
  for (const b of buildings) counts[b.geo]++
  return counts
}

/** Where a building's height in the model comes from. */
export function heightSource(b: Building): string {
  if (b.geo === 'virtual') return 'сценарий «Что если»: 9 этажей по проекту'
  if (b.lm && b.id < 0) return `визуализация проекта и спутниковый снимок участка: ~${b.lv} эт., стены ${b.h} м`
  if (b.lm) return `реконструкция по фото из открытых источников: ${b.lv} эт., стены ${b.h} м + купола/башни`
  if (b.sch && b.rc === 'assumed' && !b.rp) return `типовой проект школы: ${b.lv} эт. (в OSM этажность не указана)`
  if (b.rc === 'reconstructed') return `AI-реконструкция по ${b.rp ?? 0} фото: ${b.lv} эт., ${b.h} м до карниза`
  if (b.rc === 'assumed') return `AI-оценка по ${b.rp ?? 0} фото (частично по соседям): ${b.lv} эт.`
  const s = STOREY[b.cls]
  const rule = `${num(s.m)} м на этаж + ${num(s.extra)} м цоколь/парапет`
  const roof = b.cls === 'house' || b.cls === 'aux' ? '; скатная крыша поверх — процедурная' : ''
  if (b.h) return `OSM height = ${b.h} м до карниза${roof}`
  if (b.lv) return `OSM building:levels = ${b.lv} эт. × ${rule}${roof}`
  const big = b.cls === 'house' && b.floors === 2 ? `допущение: дом ≥ ${BIG_HOUSE_M2} м² — 2 эт.; ` : ''
  const what = b.geo === 'assumed' ? `тип «${b.b}» из OSM, этажность по нормам типа` : 'нет данных: тип и этажность по площади застройки'
  return `${what}: ${big}${b.floors} эт. × ${rule}${roof}`
}

const num = (v: number) => v.toLocaleString('ru-RU', { maximumFractionDigits: 1 })

export type Origin = 'osm' | 'model' | 'assumption' | 'missing'
export const ORIGIN_LABEL: Record<Origin, string> = {
  osm: 'OpenStreetMap',
  model: 'расчёт модели',
  assumption: 'допущение',
  missing: 'нет данных',
}

/** Gaps found in the sources, and what the twin does instead (shown, never hidden). */
export const DATA_GAPS: { topic: string; origin: Origin; gap: string; instead: string }[] = [
  {
    topic: 'Высота зданий',
    origin: 'osm',
    gap: 'Этажность указана у ~3 % зданий, высота — ни у одного',
    instead: 'Остальные получают этажность и высоту этажа по классу здания (дом 3 м + цоколь, многоэтажка 3 м + техподполье и чердак, соцобъект 3,6 м) и помечены как предположительные; дома ≥ 250 м² считаются двухэтажными',
  },
  {
    topic: 'Пропущенные здания',
    origin: 'model',
    gap: 'В OSM нет ~24 тыс. зданий города — в основном частные дома и хозпостройки',
    instead: 'Добавлены контуры Microsoft Global ML Building Footprints (распознаны ИИ по снимкам), без типа и высоты',
  },
  {
    topic: 'Тип зданий',
    origin: 'osm',
    gap: 'У большинства зданий только building=yes',
    instead: 'Тип оценивается по площади; такие здания помечены «недостаточно данных»',
  },
  {
    topic: 'Форма крыш и фасады',
    origin: 'missing',
    gap: 'roof:shape почти не заполнен; фотографий фасадов в системе нет',
    instead: 'Скатные крыши частного сектора и детали многоэтажек (пояса, лоджии, парапет) достроены процедурно по типовым решениям; окна — текстура, а не реальная раскладка',
  },
  {
    topic: 'Сети водоснабжения',
    origin: 'missing',
    gap: 'Трубопроводы и насосные станции в открытых данных отсутствуют',
    instead: 'Потребление считается по зданиям; сеть не моделируется',
  },
  {
    topic: 'Электросети',
    origin: 'assumption',
    gap: 'Есть только 6 подстанций, без линий и мощностей',
    instead: 'Здание питается от ближайшей подстанции, мощность трансформаторов — допущение',
  },
  {
    topic: 'Транспортные потоки',
    origin: 'model',
    gap: 'Нет подсчётов трафика; Левобережье в OSM описано неполно',
    instead: 'Гравитационная модель поездок с явной калибровкой Левобережья',
  },
  {
    topic: 'Планы зданий',
    origin: 'missing',
    gap: 'Нет поэтажных планов, лестниц и пожарных выходов',
    instead: 'LOD 4 и эвакуация внутри зданий не моделируются',
  },
]
