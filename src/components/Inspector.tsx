import type { ReactNode } from 'react'
import { substationLoad, type EnergyModel } from '../lib/energy'
import { fmt, pct } from '../lib/format'
import { CLASS_LABEL } from '../lib/model'
import { LOAD_PEAK_FACTOR, PEAK_HOUR, TRAFFIC, hourLabel } from '../lib/profiles'
import { ROAD_CLASS_LABEL, edgeState, roadName, type TrafficModel } from '../lib/traffic'
import { heightSource, statusCounts } from '../lib/verification'
import { VERIFICATION } from '../map/palette'
import type { Building, CityKpi, CityProps, Selection } from '../types'
import { StatusBadge } from './StatusBadge'
import { ReconstructPanel } from './ReconstructPanel'
import type { Reconstruction } from '../ai/reconstruct'
import { LANDMARK_BY_ID, type Landmark } from '../data/landmarks'

const BANK = { R: 'Правый берег', L: 'Левый берег' }

interface Props {
  selection: Selection
  byId: Map<number, Building>
  kpi: CityKpi
  traffic: TrafficModel
  energy: EnergyModel
  hour: number
  onClose: () => void
  recon: Record<number, Reconstruction>
  footprint: (b: Building) => Promise<[number, number][] | undefined>
  onReconstruct: (r: Reconstruction) => void
  onRemoveReconstruction: (id: number) => void
}

export function Inspector({ selection, onClose, recon, footprint, onReconstruct, onRemoveReconstruction, ...ctx }: Props) {
  if (!selection) return null
  return (
    <aside className="panel shrink-0 p-4">
      {selection.kind === 'building' ? (
        <>
          <BuildingCard b={selection.building} fromTiles={selection.source === 'tiles'} onClose={onClose} />
          {selection.source === 'twin' && selection.building.id > 0 && !selection.building.lm && (
            <ReconstructPanel
              building={selection.building}
              byId={ctx.byId}
              record={recon[selection.building.id]}
              footprint={footprint}
              onSave={onReconstruct}
              onRemove={onRemoveReconstruction}
            />
          )}
        </>
      ) : selection.kind === 'area' ? (
        <AreaCard ids={selection.ids} {...ctx} onClose={onClose} />
      ) : selection.kind === 'road' ? (
        <RoadCard edge={selection.edge} {...ctx} onClose={onClose} />
      ) : (
        <CityCard p={selection.feature} {...ctx} onClose={onClose} />
      )}
    </aside>
  )
}

type Ctx = Omit<Props, 'selection' | 'onClose' | 'recon' | 'footprint' | 'onReconstruct' | 'onRemoveReconstruction'> & { onClose: () => void }

function AreaCard({ ids, byId, onClose }: Ctx & { ids: number[] }) {
  const list = ids.map((id) => byId.get(id)).filter((b): b is Building => Boolean(b))
  const sum = (f: (b: Building) => number) => list.reduce((s, b) => s + f(b), 0)
  const area = sum((b) => b.a)
  const tallest = list.reduce<Building | undefined>((t, b) => (!t || b.height > t.height ? b : t), undefined)
  const counts = statusCounts(list)
  return (
    <>
      <Header kicker="Участок города" title={`Выделено зданий: ${fmt(list.length)}`} onClose={onClose} />
      <Rows
        rows={[
          ['Жителей (оценка)', fmt(sum((b) => b.residents))],
          ['Общая площадь', `${fmt(sum((b) => b.floorArea))} м²`],
          ['Пиковая электронагрузка', `${fmt((sum((b) => b.kw) * LOAD_PEAK_FACTOR) / 1000, 2)} МВт`],
          ['Питьевая / полив', `${fmt(sum((b) => b.potable))} / ${fmt(sum((b) => b.technical))} м³/сут`],
          ['Температура застройки', area ? `${fmt(sum((b) => b.heatTemp * b.a) / area, 1)} °C` : '—'],
          ['Солнце на крышах', `${fmt(sum((b) => b.solarKwp) / 1000, 2)} МВт пик`],
          ['Самое высокое', tallest ? `${fmt(tallest.height, 1)} м · ${tallest.nm ?? CLASS_LABEL[tallest.cls]}` : '—'],
          ['Подтверждённых / предположит. / без данных', `${fmt(counts.confirmed)} / ${fmt(counts.assumed)} / ${fmt(counts.insufficient)}`],
        ]}
      />
      <p className="mt-3 text-xs text-[var(--ink-2)]">
        В выделение попадают здания, видимые на экране; при масштабе LOD 1 мелкие здания не отображаются и не учитываются.
      </p>
    </>
  )
}

function RoadCard({ edge, traffic, hour, onClose }: Ctx & { edge: number }) {
  const e = traffic.edges[edge]
  const s = edgeState(traffic, edge, hour)
  const peak = edgeState(traffic, edge, PEAK_HOUR.traffic)
  return (
    <>
      <Header kicker={ROAD_CLASS_LABEL[e.road.hw]} title={roadName(e)} onClose={onClose} />
      <Rows
        rows={[
          [`Загрузка в ${hourLabel(hour)}`, <span className="inline-flex gap-2">{pct(s.vc)} <StatusBadge load={s.vc} /></span>],
          ['Поток', `${fmt(s.flow)} авт/ч`],
          ['Пропускная способность', `${fmt(e.capacity)} авт/ч`],
          ['Скорость', `${fmt(s.kmh)} из ${fmt(s.freeKmh)} км/ч`],
          [`В час пик (${hourLabel(PEAK_HOUR.traffic)})`, `${pct(peak.vc)} · ${fmt(peak.kmh)} км/ч`],
          ['Полос', e.road.ln ?? '—'],
          ['Длина участка', `${fmt(e.length)} м`],
        ]}
      />
      <p className="mt-3 text-xs text-[var(--ink-2)]">OSM way {e.road.id}. Поток — результат модели распределения поездок.</p>
    </>
  )
}

function Header({ kicker, title, onClose }: { kicker: string; title: string; onClose: () => void }) {
  return (
    <div className="mb-3 flex items-start justify-between gap-2">
      <div>
        <div className="text-xs uppercase tracking-wide text-[var(--ink-2)]">{kicker}</div>
        <h2 className="text-base font-semibold leading-snug text-[var(--ink-1)]">{title}</h2>
      </div>
      <button onClick={onClose} className="rounded px-2 text-lg leading-none text-[var(--ink-2)] hover:bg-[var(--hover)]" aria-label="Закрыть">
        ×
      </button>
    </div>
  )
}

function Rows({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="divide-y divide-[var(--line)] text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="flex justify-between gap-3 py-1.5">
          <dt className="text-[var(--ink-2)]">{k}</dt>
          <dd className="text-right tabular-nums text-[var(--ink-1)]">{v}</dd>
        </div>
      ))}
    </dl>
  )
}

function BuildingCard({ b, fromTiles, onClose }: { b: Building; fromTiles: boolean; onClose: () => void }) {
  return (
    <>
      <Header kicker={b.z ? BANK[b.z] : 'Здание'} title={b.nm ?? CLASS_LABEL[b.cls]} onClose={onClose} />
      {LANDMARK_BY_ID.has(b.id) && <LandmarkInfo l={LANDMARK_BY_ID.get(b.id)!} />}
      {b.sch === 1 && (
        <p className="mb-3 text-xs text-[var(--ink-2)]">
          🏫 Детализация по типовому проекту школы: цоколь, межэтажные пояса, цветной парапет, входная группа с козырьком к ближайшей магистрали, флагшток, выходы на кровлю. Реальный фасад не сверен с фото — его можно уточнить AI-реконструкцией ниже.
        </p>
      )}
      <Rows
        rows={[
          ['Тип объекта', CLASS_LABEL[b.cls]],
          ['Геометрия', <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: VERIFICATION[b.geo].color }} />{VERIFICATION[b.geo].label}</span>],
          ['Источник высоты', heightSource(b)],
          ['Высота (расчётная)', `${fmt(b.height, 1)} м · ${b.floors} эт.`],
          ['Площадь застройки', `${fmt(b.a)} м²`],
          ['Общая площадь', `${fmt(b.floorArea)} м²`],
          ...(b.residents > 0 ? ([['Жителей (оценка)', fmt(b.residents)]] as [string, ReactNode][]) : []),
          ['Электропотребление', `${fmt(b.kw, 1)} кВт`],
          ['Питьевая вода', `${fmt(b.potable, 2)} м³/сут`],
          ['Техническая / поливная', `${fmt(b.technical, 2)} м³/сут`],
          ['Тепловая нагрузка', `${fmt(b.heatIndex)} / 100 · ${fmt(b.heatTemp, 1)} °C`],
          ...(b.cooling > 0.05 ? ([['Охлаждение озеленением', `−${fmt(b.cooling, 1)} °C`]] as [string, ReactNode][]) : []),
          ['Водный стресс', `${fmt(b.waterStress)} / 100`],
          ['Полив', b.technical > 0 ? (b.aryk ? 'из арыков / каналов' : 'из водопровода') : '—'],
          ['Солнечная станция на крыше', b.solarKwp > 0 ? `${fmt(b.solarKwp, 1)} кВт пик · ${fmt(b.solarMwh, 1)} МВт·ч/год` : 'крыша мала'],
          ...(!fromTiles ? ([['До воды (река/канал)', `${fmt(b.wd)} м`]] as [string, ReactNode][]) : []),
        ]}
      />
      <p className="mt-3 text-xs text-[var(--ink-2)]">
        {fromTiles
          ? 'Здание из тайлов OpenFreeMap: тип и метрики оценены только по высоте и площади.'
          : b.lm && b.id < 0
            ? LANDMARK_BY_ID.get(b.id)?.created?.footprintNote
          : b.id < 0
            ? 'Здание сценария «Новый ЖК»: 9 этажей, метрики — модельная оценка.'
            : b.src === 'ml'
              ? 'Этого здания нет в OSM: контур распознан ИИ Microsoft по спутниковым снимкам (Global ML Building Footprints, ODbL). Тип и этажность неизвестны — оценка по площади.'
              : `OSM way ${b.id}. Метрики — модельная оценка цифрового двойника.`}
      </p>
    </>
  )
}

function CityCard({ p, kpi, energy, hour, onClose }: Ctx & { p: CityProps }) {
  if (p.kind === 'zone') {
    const z = kpi.byBank[p.id === 'left-bank' ? 'L' : 'R']
    return (
      <>
        <Header kicker="Городская зона" title={p.name} onClose={onClose} />
        {p.note && <p className="mb-2 text-sm text-[var(--ink-2)]">{p.note}</p>}
        <Rows
          rows={[
            ['Зданий в модели', fmt(z.buildings)],
            ['Жителей (оценка)', fmt(z.residents)],
            ['Пиковая электронагрузка', `${fmt(z.mw, 1)} МВт`],
            ['Водопотребление', `${fmt(z.waterM3 / 1000, 1)} тыс. м³/сут`],
          ]}
        />
      </>
    )
  }
  if (p.kind === 'bridge') {
    const l = kpi.bridges.find((b) => b.id === p.id)
    return (
      <>
        <Header kicker="Мост через Сырдарью" title={p.name} onClose={onClose} />
        <Rows
          rows={[
            [`Загрузка в ${hourLabel(hour)}`, l?.closed ? 'закрыт на ремонт' : l ? <span className="inline-flex gap-2">{pct(l.load * TRAFFIC[hour])} <StatusBadge load={l.load * TRAFFIC[hour]} /></span> : '—'],
            [`Загрузка в час пик (${hourLabel(PEAK_HOUR.traffic)})`, l ? pct(l.load) : '—'],
            ['Поток в час пик', l ? `${fmt(l.demand)} авт/ч` : '—'],
            ['Пропускная способность', l && l.capacity !== p.capacity ? `${fmt(l.capacity)} из ${fmt(p.capacity ?? 0)} авт/ч (ремонт)` : `${fmt(p.capacity ?? 0)} авт/ч`],
            ['Полос движения', p.lanes ?? '—'],
          ]}
        />
      </>
    )
  }
  if (p.kind === 'chp') {
    return (
      <>
        <Header kicker="Энергетика" title={p.name} onClose={onClose} />
        <Rows
          rows={[
            ['Роль', 'Тепло и электроэнергия города'],
            ['Нагрузка города (модель)', `${fmt(kpi.gridMw, 1)} МВт`],
          ]}
        />
        <p className="mt-3 text-xs text-[var(--ink-2)]">Контур площадки — OpenStreetMap. Нагрузка подстанций — во вкладке «Энергия».</p>
      </>
    )
  }
  if (p.kind === 'chimney') {
    return (
      <>
        <Header kicker="Кызылординская ТЭЦ" title={p.name} onClose={onClose} />
        <Rows rows={[['Высота (оценка)', `${fmt(p.height ?? 0)} м`], ['Маркировка', 'Красно-белая, авиационная']]} />
        <p className="mt-3 text-xs text-[var(--ink-2)]">Положение — OpenStreetMap и снимок Esri; высота в OSM не указана, взята оценка.</p>
      </>
    )
  }
  const sub = p.kind === 'substation' ? energy.substations.find((s) => s.id === p.id) : undefined
  if (sub) {
    const load = substationLoad(sub, hour, energy)
    return (
      <>
        <Header kicker={`Подстанция ${sub.kv} кВ`} title={sub.name} onClose={onClose} />
        <Rows
          rows={[
            [`Загрузка в ${hourLabel(hour)}`, <span className="inline-flex gap-2">{pct(load)} <StatusBadge load={load} kind="grid" /></span>],
            [`Пиковая нагрузка (${hourLabel(PEAK_HOUR.load)})`, `${fmt(sub.peakMw, 1)} МВт`],
            ['Мощность трансформаторов', `${fmt(sub.capacityMw)} МВт`],
            ['Питает зданий', fmt(sub.buildings)],
            ['Жителей в зоне', fmt(sub.residents)],
          ]}
        />
        <p className="mt-3 text-xs text-[var(--ink-2)]">Положение — OpenStreetMap. Мощность и зона питания (ближайшая подстанция) — модельная оценка.</p>
      </>
    )
  }
  return (
    <>
      <Header kicker="Объект" title={p.name} onClose={onClose} />
      <Rows rows={p.kv ? [['Напряжение', `${p.kv} кВ`]] : []} />
    </>
  )
}

/** Address, history and sources of a landmark modelled from public photos. */
function LandmarkInfo({ l }: { l: Landmark }) {
  const link = (x: { title: string; url: string }) => (
    <li key={x.url}>
      <a href={x.url} target="_blank" rel="noreferrer" className="text-[var(--accent)] underline">
        {x.title}
      </a>
    </li>
  )
  return (
    <div className="mb-3 text-xs text-[var(--ink-1)]">
      <div className="mb-1 font-semibold">{l.kind}</div>
      <div className="text-[var(--ink-2)]">
        📍 {l.address} · {l.built}
      </div>
      <p className="mt-1.5 text-[var(--ink-2)]">{l.description}</p>
      <details className="mt-1.5">
        <summary className="cursor-pointer text-[var(--ink-2)]">Фото и источники 3D-модели</summary>
        <ul className="mt-1 list-disc space-y-0.5 pl-4">
          {l.photos.map(link)}
          {l.sources.map(link)}
        </ul>
        <p className="mt-1 text-[var(--ink-2)]">{l.caveat}</p>
      </details>
    </div>
  )
}
