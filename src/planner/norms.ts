// Planning norms and working unit rates of the AI City Planner. Every value carries the basis it
// rests on. None of the KZT rates below is a confirmed price: they are working assumptions of the
// order of magnitude, shown as such in the UI, and are replaced by web-researched rates with a cited
// source (server/planner/ai.ts) or by the user's own figures. A commercial offer is needed for each.
import type { VariantId } from './types.js'

export const PERSONS_PER_FLAT = 2.8 // same household size as the twin's what-if engine (src/sim/district.ts)

/** Kyzylorda climate used by the heat model. */
export const CLIMATE = {
  designWinterC: -25,
  source: 'Расчётная зимняя температура для Кызылорды принята −25 °C (ориентир по СП РК 2.04-01 «Строительная климатология»; проверить по действующей редакции).',
}

export interface VariantSpec {
  title: string
  concept: string
  /** Net living area per resident, m² */
  netPerResident: number
  /** Net-to-gross ratio of residential floor area */
  efficiency: number
  carsPerFlat: number
  undergroundShare: number
  greenPerResident: number
  waterLpd: number // litres per resident per day, cold + hot
  kwPerFlat: number // design electric load per flat incl. simultaneity
  heatWm2: number // design heating load per m² of gross area
  carShare: number // share of daily trips by car
  ptShare: number // share of daily trips by public transport
  retailGround: boolean
  extraSocial: boolean // clinic and sports ground
  housingRate: number // KZT per m² of residential gross area
  socialRate: number // KZT per m² of school / kindergarten / clinic
  landscapingRate: number // KZT per m² of green area
}

export const VARIANTS: Record<VariantId, VariantSpec> = {
  economy: {
    title: 'Economy',
    concept: 'Минимум затрат: типовые 9-этажные секционные дома, открытые парковки, магазин отдельным зданием, местная котельная. Сети — по кратчайшим трассам.',
    netPerResident: 20, efficiency: 0.75, carsPerFlat: 0.5, undergroundShare: 0, greenPerResident: 6,
    waterLpd: 230, kwPerFlat: 1.5, heatWm2: 60, carShare: 0.25, ptShare: 0.32, retailGround: false, extraSocial: false,
    housingRate: 300_000, socialRate: 400_000, landscapingRate: 6_000,
  },
  standard: {
    title: 'Standard',
    concept: 'Современные 7–9-этажные дома периметральной застройки с закрытыми дворами без машин, коммерция на первых этажах, парковки вдоль улиц, сквер.',
    netPerResident: 25, efficiency: 0.75, carsPerFlat: 0.8, undergroundShare: 0, greenPerResident: 10,
    waterLpd: 250, kwPerFlat: 2.0, heatWm2: 50, carShare: 0.32, ptShare: 0.28, retailGround: true, extraSocial: false,
    housingRate: 380_000, socialRate: 450_000, landscapingRate: 10_000,
  },
  premium: {
    title: 'Premium',
    concept: 'Камерные 5–6-этажные дома и башня-акцент, улучшенные фасады и материалы, подземный паркинг, парк, амбулатория и спортплощадка.',
    netPerResident: 32, efficiency: 0.72, carsPerFlat: 1.2, undergroundShare: 0.7, greenPerResident: 16,
    waterLpd: 280, kwPerFlat: 3.0, heatWm2: 45, carShare: 0.42, ptShare: 0.2, retailGround: true, extraSocial: true,
    housingRate: 520_000, socialRate: 520_000, landscapingRate: 16_000,
  },
}

/** Model assumptions shared by all variants. Each `basis` is shown next to the number it produces. */
export const NORMS = {
  schoolPerK: { value: 180, basis: 'Мест в школе на 1000 жителей — допущение модели для молодой демографии Кызылординской обл.; проверить по СП РК 3.01-101 и демографическому прогнозу.' },
  kindergartenPerK: { value: 90, basis: 'Мест в детском саду на 1000 жителей — допущение модели; проверить по СП РК 3.01-101 и очереди в ДДО города.' },
  schoolGfaPerPlace: 12, // m² gross per pupil
  kindergartenGfaPerPlace: 14,
  schoolWithinM: 750, // an existing school this close takes the pupils instead of a new one
  hotShare: { value: 0.4, basis: 'Доля горячей воды в общем водопотреблении 40 % — ориентир СП РК 4.01-101, принятый в модели.' },
  peakHourShare: { value: 0.1, basis: 'В час пик совершается 10 % суточных поездок — типичное допущение транспортных моделей.' },
  tripsPerResident: { value: 2.4, basis: 'Подвижность 2,4 поездки на жителя в сутки — допущение для среднего города РК.' },
  carOccupancy: 1.4,
  busCapacity: 60, // effective passengers per bus run
  laneCapacity: 800, // vehicles per hour per lane on a city street
  nonResKwM2: 0.04,
  transformerKw: 1300, // one 2×1000 kVA package substation serves about this design load
  spaceM2: 25, // surface parking incl. aisles
  roadCarriage: { local: 7, main: 14 },
  chpMaxM: 3000, // farther than this a local boiler house is cheaper than a new heat main (assumption)
}

export interface RateSpec {
  label: string
  unit: string
  rate: number
  basis: string
  /** What Claude should look for on the web to confirm or replace this rate. */
  search: string
}

export const ASSUMED = 'Рабочее допущение порядка величины, не подтверждено источником. Требуется КП подрядчика или расчёт по сметным нормативам РК (ЕСЦ РК).'

/** Unit rates in KZT; variant-specific building rates live in VARIANTS. */
export const RATES: Record<string, RateSpec> = {
  road_m2: { label: 'Улично-дорожная сеть (асфальтобетон с основанием, бордюры)', unit: 'м²', rate: 25_000, basis: ASSUMED, search: 'стоимость 1 м2 строительства автодороги асфальт Казахстан тенге' },
  parking_surface: { label: 'Открытая парковка', unit: 'машино-место', rate: 450_000, basis: ASSUMED, search: 'стоимость устройства парковки за машино-место Казахстан' },
  parking_underground: { label: 'Подземный паркинг', unit: 'машино-место', rate: 6_000_000, basis: ASSUMED, search: 'стоимость строительства подземного паркинга за машино-место Казахстан тенге' },
  water_m: { label: 'Холодное водоснабжение (ПЭ труба, прокладка)', unit: 'м', rate: 70_000, basis: ASSUMED, search: 'стоимость прокладки водопровода за метр Казахстан тенге' },
  hot_m: { label: 'Горячее водоснабжение (изолированная труба)', unit: 'м', rate: 95_000, basis: ASSUMED, search: 'стоимость прокладки трубопровода ГВС за метр Казахстан' },
  heat_m: { label: 'Тепловая сеть 2-трубная в ППУ-изоляции', unit: 'м', rate: 180_000, basis: ASSUMED, search: 'стоимость строительства тепловых сетей ППУ за метр Казахстан тенге' },
  power_m: { label: 'Кабельные линии 10/0,4 кВ', unit: 'м', rate: 45_000, basis: ASSUMED, search: 'стоимость прокладки кабельной линии 10 кВ за метр Казахстан' },
  transformer: { label: 'Комплектная трансформаторная подстанция 2×1000 кВА', unit: 'шт', rate: 45_000_000, basis: ASSUMED, search: 'цена КТП 2х1000 кВА Казахстан тенге' },
  sewer_m: { label: 'Самотёчная канализация', unit: 'м', rate: 85_000, basis: ASSUMED, search: 'стоимость прокладки канализации за метр Казахстан тенге' },
  boiler_kw: { label: 'Блочно-модульная котельная', unit: 'кВт', rate: 60_000, basis: ASSUMED, search: 'стоимость блочно-модульной котельной за кВт Казахстан тенге' },
  shop_m2: { label: 'Магазин (отдельное здание)', unit: 'м²', rate: 300_000, basis: ASSUMED, search: 'стоимость строительства торгового здания за м2 Кызылорда' },
  concrete_m3: { label: 'Бетон товарный В25', unit: 'м³', rate: 32_000, basis: ASSUMED, search: 'цена бетона М350 В25 за куб Кызылорда' },
  rebar_t: { label: 'Арматура А500С', unit: 'т', rate: 360_000, basis: ASSUMED, search: 'цена арматуры А500С за тонну Казахстан' },
  asphalt_t: { label: 'Асфальтобетонная смесь', unit: 'т', rate: 28_000, basis: ASSUMED, search: 'цена асфальтобетонной смеси за тонну Казахстан' },
  housing_m2: { label: 'Жилые дома', unit: 'м²', rate: 0, basis: ASSUMED, search: 'стоимость строительства 1 м2 жилья Кызылординская область бюро национальной статистики' },
}

export const DESIGN_PCT = { value: 0.04, basis: 'Проектирование и изыскания ≈ 4 % стоимости СМР — допущение модели; уточнить по сборнику цен на проектные работы РК.' }
export const LOGISTICS_PCT = { value: 0.03, basis: 'Доставка материалов и техники ≈ 3 % СМР — допущение модели; зависит от поставщиков и плеча доставки.' }
export const CONTINGENCY_PCT = 0.1

/** Material intensities used to size the materials list (it is part of the construction cost, not added on top). */
export const INTENSITY = {
  concreteM3PerM2: 0.35,
  rebarTPerM2: 0.045,
  asphaltTPerM2: 0.2, // 8–9 cm of hot mix
  basis: 'Удельный расход: бетон 0,35 м³ и арматура 45 кг на м² монолитно-каркасного здания, асфальт 0,2 т на м² покрытия — типовые ориентиры, не проект.',
}
