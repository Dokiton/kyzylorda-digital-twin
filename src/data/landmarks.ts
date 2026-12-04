// Landmarks of Kyzylorda with a shape a plain extrusion cannot show. Each sits on its OSM footprint
// (rectangle centre and long-axis angle computed from the footprint); walls are extruded by the map,
// domes, drums, minarets, towers and the stela are added as 3D parts. Sizes of the parts are
// estimates read from public photos: the twin marks them "reconstructed", never "confirmed".
import type { CityData } from './loadCity'
import { enrich } from '../lib/model'

/** Part of a landmark in its local frame: x along the footprint's long axis, y across it, z up (metres from the footprint centre). */
export interface LandmarkPart {
  shape: string // mesh key, see src/map/deck/monuments.ts
  at: [number, number, number] // base centre
  size: [number, number, number] // extent along x, y, z
  color: string
}

export interface Landmark {
  id: number // OSM way of the footprint
  name: string
  kind: string
  address: string
  built: string
  description: string
  center: [number, number] // footprint rectangle centre
  angle: number // long axis, degrees counter-clockwise from east
  length: number // footprint rectangle, m
  width: number
  wall: number // height of the extruded walls, m
  floors: number
  facade: string
  parts: LandmarkPart[]
  photos: { title: string; url: string }[]
  sources: { title: string; url: string }[]
  caveat: string
}

export const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, color: string): LandmarkPart => ({ shape: 'box', at: [x, y, z], size: [sx, sy, sz], color })
export const cyl = (x: number, y: number, z: number, d: number, h: number, color: string, seg = 16): LandmarkPart => ({ shape: `cyl${seg}`, at: [x, y, z], size: [d, d, h], color })
export const frustum = (x: number, y: number, z: number, d0: number, d1: number, h: number, color: string): LandmarkPart => ({ shape: `fr:${(d1 / d0).toFixed(2)}`, at: [x, y, z], size: [d0, d0, h], color })
export const cone = (x: number, y: number, z: number, d: number, h: number, color: string): LandmarkPart => ({ shape: 'cone', at: [x, y, z], size: [d, d, h], color })
export const dome = (x: number, y: number, z: number, d: number, h: number, color: string): LandmarkPart => ({ shape: 'dome', at: [x, y, z], size: [d, d, h], color })
export const pyramid = (x: number, y: number, z: number, sx: number, sy: number, h: number, color: string): LandmarkPart => ({ shape: 'pyr', at: [x, y, z], size: [sx, sy, h], color })

/** A minaret: shaft, balconies, lantern, spire and finial. */
function minaret(x: number, y: number, o: { d: number; h: number; shaft: string; trim: string; cap: string; balconies: number[]; seg?: number }): LandmarkPart[] {
  const seg = o.seg ?? 16
  return [
    cyl(x, y, 0, o.d, o.h, o.shaft, seg),
    ...o.balconies.map((z) => cyl(x, y, z, o.d * 1.4, 0.7, o.trim)),
    cyl(x, y, o.h, o.d * 0.75, 3, o.trim, seg),
    cone(x, y, o.h + 3, o.d * 0.85, o.d * 1.9, o.cap),
    cyl(x, y, o.h + 3 + o.d * 1.9, 0.25, 1.5, GOLD, 8),
  ]
}

const GOLD = '#d4a017'
const WHITE = '#f4f2ec'

const COMMONS = 'https://commons.wikimedia.org/wiki/'

export const LANDMARKS: Landmark[] = [
  {
    id: 451322539,
    name: 'Мечеть Айтбая',
    kind: 'Мечеть, памятник истории и культуры',
    address: 'ул. К. Сатпаева, 18 (по другим данным — 14/1)',
    built: '1878',
    description:
      'Старейшая мечеть города, построена на средства бухарского купца Айтбая Балтабаева. Одноэтажный зал из жёлтого кирпича с белой колоннадой, белый барабан с большим голубым куполом, высокий восьмигранный кирпичный минарет с голубым шатром и малые угловые минареты.',
    center: [65.493581, 44.83926],
    angle: 87.5,
    length: 32.1,
    width: 25.3,
    wall: 7,
    floors: 1,
    facade: '#c9a46f',
    parts: [
      box(0, 0, 7, 32.7, 25.9, 0.8, WHITE),
      cyl(0, 0, 7.8, 9, 3.5, WHITE, 24),
      dome(0, 0, 11.3, 10.5, 7, '#2f7fd6'),
      cyl(0, 0, 18.3, 0.3, 2.2, GOLD, 8),
      // Colonnade along the west facade.
      ...[-12, -8, -4, 0, 4, 8, 12].map((x) => cyl(x, -14.2, 0, 0.7, 7, WHITE, 8)),
      box(0, -14.2, 7, 26, 1.2, 0.6, WHITE),
      ...minaret(-18.5, 8, { d: 3.4, h: 24, shaft: '#b98d5a', trim: WHITE, cap: '#2f7fd6', balconies: [16, 21], seg: 8 }),
      ...[[16, 12.6], [16, -12.6], [-16, -12.6]].flatMap(([x, y]) => [cyl(x, y, 0, 1.6, 9.5, '#e8e2d4', 8), dome(x, y, 9.5, 1.9, 1.8, '#2f7fd6')]),
    ],
    photos: [
      { title: 'Мечеть Айтбая, вид с запада (Wikimedia Commons)', url: `${COMMONS}File:Мечеть_Айтбая,_Кызылорда,_2009,_вид_с_запада.jpg` },
      { title: 'Все фото мечети (Wikimedia Commons)', url: `${COMMONS}Category:Aitbai_Mosque_in_Kyzylorda` },
    ],
    sources: [
      { title: 'archaeology.kz: Мечеть Айтбай', url: 'https://archaeology.kz/en/heritages/aitbai-meshiti' },
      { title: 'kupi.com: Aitbay mosque', url: 'https://www.kupi.com/en-ae/explore/kazakhstan/kyzylorda/aitbay-mosque' },
    ],
    caveat: 'Контур OSM без названия в 24 м от точки Wikidata — сопоставлен по положению. Высота минарета и купола оценена по фото.',
  },
  {
    id: 216741866,
    name: 'Свято-Казанский храм',
    kind: 'Православный храм, памятник архитектуры',
    address: 'пер. Татлыбаева, 5',
    built: '1890–1895',
    description:
      'Храм иконы Казанской Божией Матери в русско-византийском стиле, из жёлтого кирпича. Центральный восьмигранный барабан с большим куполом, малые главки по углам, высокий входной объём с главкой над порталом.',
    center: [65.487029, 44.842941],
    angle: -18.2,
    length: 28,
    width: 18.8,
    wall: 9,
    floors: 2,
    facade: '#d6b06f',
    parts: [
      box(0, 0, 9, 28.4, 19.2, 0.6, '#e6cf9f'),
      cyl(1.5, 0, 9.6, 8, 6, '#d6b06f', 8),
      cyl(1.5, 0, 15.6, 8.6, 0.5, '#e6cf9f', 8),
      dome(1.5, 0, 16.1, 8.8, 5.5, '#aeb7c1'),
      cyl(1.5, 0, 21.6, 0.25, 2.8, GOLD, 8),
      ...[[7, 5.5], [7, -5.5], [-4, 5.5], [-4, -5.5]].flatMap(([x, y]) => [cyl(x, y, 9.6, 2.6, 2.6, '#d6b06f', 8), dome(x, y, 12.2, 2.9, 2.2, '#aeb7c1'), cyl(x, y, 14.4, 0.15, 1.2, GOLD, 8)]),
      // Entrance volume on the west end.
      box(-11.5, 0, 0, 5, 8, 12.5, '#d6b06f'),
      cyl(-11.5, 0, 12.5, 2.8, 2, '#d6b06f', 8),
      dome(-11.5, 0, 14.5, 3.1, 2.4, '#aeb7c1'),
      cyl(-11.5, 0, 16.9, 0.15, 1.4, GOLD, 8),
    ],
    photos: [
      { title: 'Казанская церковь, 2009 (Wikimedia Commons)', url: `${COMMONS}File:Казанская_церковь,_Кызылорда,_2009.jpg` },
      { title: 'Все фото храма (Wikimedia Commons)', url: `${COMMONS}Category:Church_of_the_Theotokos_of_Kazan_in_Kyzylorda` },
    ],
    sources: [{ title: '101hotels: храмы Кызылординской области', url: 'https://101hotels.com/recreation/kazakhstan/region/kizilordinskaya_oblast/points/temples' }],
    caveat: 'Число и размер малых главок оценены по фото; внутреннее устройство не моделируется.',
  },
  {
    id: 452054205,
    name: 'Железнодорожный вокзал Кызылорда',
    kind: 'Вокзал, памятник архитектуры (здание 1905 г.)',
    address: 'ул. Орынбая Жанадилова, 18а (по другим данным — 16)',
    built: '1905, второе здание 1968–1969',
    description:
      'Длинное двухэтажное здание в стиле модерн: кремовые стены с белым декором, высокий центральный объём с большим арочным окном и аттиком, угловые павильоны с зелёными шатровыми крышами, зелёная кровля крыльев.',
    center: [65.495195, 44.85449],
    angle: 168.4,
    length: 66.4,
    width: 13.5,
    wall: 9,
    floors: 2,
    facade: '#efe0b0',
    parts: [
      box(0, 0, 9, 66.8, 13.9, 0.6, WHITE),
      box(0, 0, 0, 16, 16.5, 13.5, '#f2e6c0'),
      box(0, 0, 13.5, 16.4, 16.9, 0.6, WHITE),
      box(0, -8.3, 14.1, 9, 0.6, 3, WHITE),
      ...[[-7.6, -8], [7.6, -8], [-7.6, 8], [7.6, 8]].map(([x, y]) => cyl(x, y, 14.1, 0.9, 3.5, WHITE, 8)),
      pyramid(0, 0, 14.1, 14, 15, 3, '#3f8a5a'),
      ...[-20.5, 20.5].map((x) => pyramid(x, 0, 9.6, 25, 13.5, 3, '#3f8a5a')),
      ...[-29.2, 29.2].flatMap((x) => [box(x, 0, 0, 8, 15.5, 11, '#f2e6c0'), pyramid(x, 0, 11, 8.4, 15.9, 3.5, '#3f8a5a'), dome(x, 0, 14.5, 2.4, 2.4, '#3f8a5a'), cyl(x, 0, 16.9, 0.2, 1.2, WHITE, 8)]),
    ],
    photos: [
      { title: 'Кызылорда, вокзал (Wikimedia Commons)', url: `${COMMONS}File:Кызылорда,_вокзал.jpg` },
      { title: 'Все фото вокзала (Wikimedia Commons)', url: `${COMMONS}Category:Kyzylorda_rail_terminal` },
    ],
    sources: [
      { title: 'railways.kz: вокзал Кызылорда', url: 'https://railways.kz/en/infrastructure/railway-stations-kazakhstan/general-information-about-train-stations/kyzylorda-railway-station/' },
      { title: 'Казправда: «Вагончик тронется, вокзал останется»', url: 'https://kazpravda.kz/n/vagonchik-tronetsya-vokzal-ostanetsya/' },
      { title: '2GIS: вокзал', url: 'https://2gis.kz/kyzylorda/firm/70000001063266677' },
    ],
    caveat: 'Контур OSM — одно здание; деление на центральный объём, крылья и павильоны и высоты частей оценены по фото.',
  },
  {
    id: 276161385,
    name: 'Мечеть Ақмешіт-Сырдария',
    kind: 'Главная соборная мечеть города',
    address: 'ул. Султана Бейбарыса, 14',
    built: '2008',
    description: 'Соборная мечеть примерно на 2000 молящихся: белый фасад с арочными окнами, большой бирюзовый купол на барабане и четыре минарета.',
    center: [65.526828, 44.786691],
    angle: -46.4,
    length: 50,
    width: 49.8,
    wall: 12,
    floors: 2,
    facade: '#f3f1ea',
    parts: [
      box(0, 0, 12, 50.6, 50.4, 1, '#ffffff'),
      cyl(0, 0, 13, 18, 5, WHITE, 24),
      cyl(0, 0, 18, 19, 0.6, '#25b0c4', 24),
      dome(0, 0, 18.6, 20, 12, '#25b0c4'),
      cyl(0, 0, 30.6, 0.5, 3, GOLD, 8),
      ...[[-23, -23], [23, -23], [-23, 23], [23, 23]].flatMap(([x, y]) => minaret(x, y, { d: 3.2, h: 38, shaft: WHITE, trim: '#25b0c4', cap: '#25b0c4', balconies: [26, 33] })),
    ],
    photos: [{ title: 'Welcome.kz: мечеть Ақмешіт-Сырдария', url: 'https://welcome.kz/en/info-cities/kyzylorda-region/kyzylorda/akmeshit-syrdarya-mosque' }],
    sources: [{ title: 'Welcome.kz: Akmeshit-Syrdarya Mosque', url: 'https://welcome.kz/en/info-cities/kyzylorda-region/kyzylorda/akmeshit-syrdarya-mosque' }],
    caveat: 'Высота минаретов и купола в источниках не указана — оценка; положение минаретов по углам здания условное.',
  },
  {
    id: 398650676,
    name: 'Монумент «Сыр Ана»',
    kind: 'Стела, смотровая площадка',
    address: 'набережная Сырдарьи, ул. С. Бейбарыса',
    built: 'дата открытия в найденных источниках не указана',
    description:
      'Стела высотой 39 м в виде танцующей женщины в национальном костюме: юбка символизирует волны Сырдарьи, вершину венчает золотой саукеле с веточкой риса. Внутри винтовая лестница из 107 ступеней на смотровую площадку.',
    center: [65.51269, 44.782555],
    angle: 90,
    length: 25.4,
    width: 25.3,
    wall: 1.2,
    floors: 1,
    facade: '#cfc8b8',
    parts: [
      frustum(0, 0, 1.2, 10, 4.2, 12, '#dfe9f0'),
      frustum(0, 0, 13.2, 4.2, 3, 15, '#f2f2f2'),
      cyl(0, 0, 28.2, 4.4, 0.8, GOLD, 24),
      cone(0, 0, 29, 3.6, 8, GOLD),
      cyl(0, 0, 37, 0.5, 2, GOLD, 8),
    ],
    photos: [{ title: 'Welcome.kz: Syr-Ana Monument', url: 'https://welcome.kz/en/info-cities/kyzylorda-region/kyzylorda/syr-ana-monument' }],
    sources: [
      { title: 'Tengrinews: 39m-tall stela inaugurated in Kyzylorda', url: 'https://en.tengrinews.kz/news/13202/' },
      { title: 'Welcome.kz: Syr-Ana Monument', url: 'https://welcome.kz/en/info-cities/kyzylorda-region/kyzylorda/syr-ana-monument' },
    ],
    caveat: 'Общая высота 39 м — из источника; фигура упрощена до юбки, корпуса и саукеле.',
  },
]

export const LANDMARK_BY_ID = new Map(LANDMARKS.map((l) => [l.id, l]))

/** Landmark buildings get their name, wall height, facade colour and the "reconstructed" status. */
export function withLandmarks(data: CityData): CityData {
  return {
    ...data,
    buildings: data.buildings.map((b) => {
      const l = LANDMARK_BY_ID.get(b.id)
      return l ? enrich({ ...b, nm: b.nm ?? l.name, lv: l.floors, h: l.wall, fc: l.facade, rc: 'reconstructed', rp: l.photos.length, lm: 1 }) : b
    }),
  }
}
