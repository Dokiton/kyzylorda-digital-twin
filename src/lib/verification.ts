// Data & Verification: what the twin knows, where it comes from, and what it has to make up.
import type { Building, GeometryStatus } from '../types'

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
  if (b.h) return `OSM height = ${b.h} м`
  if (b.lv) return `OSM building:levels = ${b.lv} × 3,2 м`
  return b.geo === 'assumed' ? `тип «${b.b}» из OSM, этажность по нормам типа` : 'нет данных: этажность по площади застройки'
}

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
    instead: 'Остальные получают высоту по типу здания и помечены как предположительные',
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
    instead: 'Крыши плоские, окна фасадов — процедурная текстура, а не реальная раскладка',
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
