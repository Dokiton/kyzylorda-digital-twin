import type { ReactNode } from 'react'
import { tone, type Theme } from '../config'
import { substationLoad, type EnergyModel } from '../lib/energy'
import { fmt, pct } from '../lib/format'
import { SOLAR, TRAFFIC } from '../lib/profiles'
import { busiestRoads, networkTotals, type TrafficModel } from '../lib/traffic'
import { HOT_C, type WaterModel } from '../lib/water'
import { SCALES, STATUS, STATUS_ICON, STATUS_LABEL, statusOf, type Status } from '../map/palette'
import { DATA_GAPS, ORIGIN_LABEL, statusCounts } from '../lib/verification'
import { VERIFICATION } from '../map/palette'
import type { Building, GeometryStatus, Selection } from '../types'
import { LoadChart } from './LoadChart'
import { StatusBadge } from './StatusBadge'

export type InfraTab = 'traffic' | 'energy' | 'water' | 'data'
const TABS: [InfraTab, string][] = [
  ['traffic', 'Транспорт'],
  ['energy', 'Энергия'],
  ['water', 'Вода'],
  ['data', 'Данные'],
]

interface Props {
  buildings: Building[]
  tab: InfraTab
  onTab: (t: InfraTab) => void
  traffic: TrafficModel
  energy: EnergyModel
  water: WaterModel
  hour: number
  theme: Theme
  onSelect: (s: Selection) => void
}

export function InfraPanel(p: Props) {
  const { tab, onTab } = p
  return (
    <section className="panel shrink-0 p-4">
      <div className="mb-3 grid grid-cols-4 gap-1" role="tablist" aria-label="Инфраструктура">
        {TABS.map(([t, label]) => (
          <button key={t} role="tab" aria-selected={tab === t} className={`chip ${tab === t ? 'chip--on' : ''}`} onClick={() => onTab(t)}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'traffic' && <TrafficTab {...p} />}
      {tab === 'energy' && <EnergyTab {...p} />}
      {tab === 'water' && <WaterTab {...p} />}
      {tab === 'data' && <DataTab {...p} />}
    </section>
  )
}

function TrafficTab({ traffic, hour, onSelect }: Props) {
  const roads = busiestRoads(traffic, hour, 5)
  const totals = networkTotals(traffic, hour)
  return (
    <>
      <Stats
        items={[
          ['Поездок на авто', fmt(traffic.peakTrips * TRAFFIC[hour]), 'в час'],
          ['Поездка по сети', fmt(totals.avgTripMin, 1), 'мин'],
          ['Время в пути, все', fmt(totals.vehHours), 'авт·ч'],
          ['CO₂ транспорта', fmt(totals.co2Tonnes, 1), 'т/ч'],
        ]}
      />
      <Heading>Мосты через Сырдарью</Heading>
      <ul className="space-y-2">
        {traffic.bridges.map((b) => (
          <li key={b.id}>
            <div className="flex justify-between gap-2 text-sm text-[var(--ink-1)]">
              <span className="truncate">{b.name}</span>
              <span className="tabular-nums">{b.closed ? 'закрыт' : pct(b.load * TRAFFIC[hour])}</span>
            </div>
            <Meter value={b.load * TRAFFIC[hour]} />
            <div className="mt-0.5 flex justify-between text-xs text-[var(--ink-2)]">
              <span className="tabular-nums">
                {b.closed ? 'ремонт, движение закрыто' : `${fmt(b.demand * TRAFFIC[hour])} из ${fmt(b.capacity)} авт/ч`}
              </span>
              {!b.closed && <StatusBadge load={b.load * TRAFFIC[hour]} />}
            </div>
          </li>
        ))}
      </ul>
      <Heading>Самые загруженные улицы</Heading>
      <ul className="divide-y divide-[var(--line)] text-sm">
        {roads.map((r) => (
          <li key={r.name}>
            <button className="flex w-full justify-between gap-2 py-1.5 text-left hover:bg-[var(--hover)]" onClick={() => {
                const path = traffic.edges[r.edge].path
                onSelect({ kind: 'road', edge: r.edge, at: path[Math.floor(path.length / 2)] })
              }}>
              <span className="truncate text-[var(--ink-1)]">{r.name}</span>
              <span className="flex shrink-0 items-center gap-2 tabular-nums text-[var(--ink-1)]">
                {pct(r.vc)} <StatusBadge load={r.vc} />
              </span>
            </button>
          </li>
        ))}
      </ul>
      <StatusLegend kind="traffic" />
      <Note>
        Гравитационная модель поездок между зонами 500 м и равновесное распределение по сети с задержками Akçelik. Линии на
        карте — машины, цвет улиц — загрузка (поток / пропускная способность), толщина — пропускная способность.
      </Note>
    </>
  )
}

function EnergyTab({ energy, hour, theme, onSelect }: Props) {
  const subs = [...energy.substations].sort((a, b) => substationLoad(b, hour, energy) - substationLoad(a, hour, energy))
  return (
    <>
      <Stats
        items={[
          ['Потребление', fmt(energy.demand[hour], 1), 'МВт'],
          energy.installedMwp > 0
            ? ['Сеть и ТЭЦ', fmt(energy.net[hour], 1), 'МВт']
            : ['Солнце, потенциал', fmt(energy.solarMwp * SOLAR[hour], 1), 'МВт'],
        ]}
      />
      <Heading>Сутки, МВт</Heading>
      <LoadChart
        hour={hour}
        theme={theme}
        series={
          energy.installedMwp > 0
            ? [
                { label: 'Потребление города', values: energy.demand },
                { label: 'Солнце, установленные панели', values: energy.pv },
                { label: energy.storageMwh > 0 ? 'Сеть и ТЭЦ, с накопителями' : 'Сеть и ТЭЦ', values: energy.net },
              ]
            : [
                { label: 'Потребление города', values: energy.demand },
                { label: 'Солнце, все пригодные крыши', values: SOLAR.map((f) => energy.solarMwp * f) },
              ]
        }
      />
      <Heading>Подстанции</Heading>
      <ul className="divide-y divide-[var(--line)] text-sm">
        {subs.map((s) => (
          <li key={s.id}>
            <button
              className="flex w-full justify-between gap-2 py-1.5 text-left hover:bg-[var(--hover)]"
              onClick={() => onSelect({ kind: 'city', feature: { kind: 'substation', id: s.id, name: s.name, kv: s.kv }, at: s.position })}
            >
              <span className="truncate text-[var(--ink-1)]">
                {s.name} <span className="text-xs text-[var(--ink-2)]">{s.kv} кВ</span>
              </span>
              <span className="flex shrink-0 items-center gap-2 tabular-nums text-[var(--ink-1)]">
                {pct(substationLoad(s, hour, energy))} <StatusBadge load={substationLoad(s, hour, energy)} kind="grid" />
              </span>
            </button>
          </li>
        ))}
      </ul>
      <Heading>Солнечные панели на крышах</Heading>
      <Rows
        rows={[
          ['Пригодных крыш', fmt(energy.solarRoofs)],
          ['Технический потенциал', `${fmt(energy.solarMwp)} МВт пик`],
          ...(energy.installedMwp > 0
            ? ([
                ['Установлено (сценарий)', `${fmt(energy.installedMwp)} МВт пик`],
                ['Накопители (сценарий)', `${fmt(energy.storageMwh)} МВт·ч`],
              ] as [string, string][])
            : []),
          ['Выработка в год', `${fmt(energy.solarGwh)} ГВт·ч`],
          ['Покрытие годового потребления', pct(energy.solarGwh / energy.annualGwh)],
        ]}
      />
      <Note>
        Пик сети — вечером, когда солнца уже нет: без накопителей панели снижают дневную нагрузку, но не вечерний пик.
        Инсоляция Кызылорды — 300+ солнечных дней, ≈1 400 кВт·ч на 1 кВт пик в год. Здания питаются от ближайшей
        подстанции.
      </Note>
    </>
  )
}

function WaterTab({ water, theme }: Props) {
  const k = (v: number) => fmt(v / 1000, 1)
  const heat = SCALES.heat
  return (
    <>
      <Stats
        items={[
          ['Питьевая', k(water.potable), 'тыс. м³/сут'],
          ['Полив', k(water.irrigation), 'тыс. м³/сут'],
        ]}
      />
      <Heading>Откуда вода для полива</Heading>
      <Split
        parts={[
          ['Арыки, каналы, река', water.aryk, 'var(--accent)'],
          ['Водопровод (питьевая)', water.mains, tone(theme) === 'light' ? '#f47230' : '#e76624'],
        ]}
      />
      <Rows
        rows={[
          ['Правый берег: питьевая / полив', `${k(water.byBank.R.potable)} / ${k(water.byBank.R.irrigation)}`],
          ['Левый берег: питьевая / полив', `${k(water.byBank.L.potable)} / ${k(water.byBank.L.irrigation)}`],
        ]}
      />
      <Heading>Тепловые острова (июль, день)</Heading>
      <Rows
        rows={[
          ['Средняя температура застройки', `${fmt(water.meanTemp, 1)} °C`],
          [`Площадь застройки ≥ ${HOT_C} °C`, pct(water.hotShare)],
        ]}
      />
      <div className="mt-2 h-2.5 rounded-sm" style={{ background: `linear-gradient(to right, ${heat.colors(theme).join(',')})` }} />
      <div className="mt-1 flex justify-between text-[11px] tabular-nums text-[var(--ink-2)]">
        {heat.stops.map((v) => (
          <span key={v}>{v} °C</span>
        ))}
      </div>
      <Note>
        Полив из арыков возможен в пределах 300 м от реки и каналов (мелкие арыки в OSM не нанесены). Тепловая карта —
        сетка 200 м, включается в «Слоях».
      </Note>
    </>
  )
}

function DataTab({ buildings }: Props) {
  const counts = statusCounts(buildings)
  const total = buildings.length
  return (
    <>
      <Heading>Достоверность 3D-геометрии</Heading>
      <ul className="space-y-1.5">
        {(Object.keys(VERIFICATION) as GeometryStatus[])
          .filter((s) => s !== 'virtual' || counts.virtual)
          .map((s) => (
            <li key={s}>
              <div className="flex justify-between gap-2 text-xs text-[var(--ink-1)]">
                <span className="flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-sm" style={{ background: VERIFICATION[s].color }} />
                  {VERIFICATION[s].label}
                </span>
                <span className="tabular-nums">
                  {fmt(counts[s])} · {pct(counts[s] / total)}
                </span>
              </div>
              <div className="mt-0.5 h-1.5 overflow-hidden rounded-full bg-[var(--line)]">
                <div className="h-full rounded-full" style={{ width: `${(counts[s] / total) * 100}%`, background: VERIFICATION[s].color }} />
              </div>
            </li>
          ))}
      </ul>
      <Note>Контуры всех зданий — OpenStreetMap. Статус описывает высоту и тип: раскраска «Достоверность» показывает его на карте.</Note>
      <Heading>Каких данных не хватает</Heading>
      <ul className="space-y-2 text-xs">
        {DATA_GAPS.map((g) => (
          <li key={g.topic}>
            <div className="flex justify-between gap-2">
              <span className="font-semibold text-[var(--ink-1)]">{g.topic}</span>
              <span className="shrink-0 text-[var(--ink-2)]">{ORIGIN_LABEL[g.origin]}</span>
            </div>
            <div className="text-[var(--ink-2)]">{g.gap}.</div>
            <div className="text-[var(--ink-1)]">→ {g.instead}.</div>
          </li>
        ))}
      </ul>
    </>
  )
}

function Stats({ items }: { items: [string, string, string][] }) {
  return (
    <div className="grid grid-cols-2 gap-2">
      {items.map(([label, value, unit]) => (
        <div key={label}>
          <div className="text-xs text-[var(--ink-2)]">{label}</div>
          <div className="flex items-baseline gap-1">
            <span className="text-xl font-semibold tabular-nums text-[var(--ink-1)]">{value}</span>
            <span className="text-xs text-[var(--ink-2)]">{unit}</span>
          </div>
        </div>
      ))}
    </div>
  )
}

function Meter({ value }: { value: number }) {
  return (
    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[var(--line)]">
      <div className="h-full rounded-full" style={{ width: `${Math.min(value, 1) * 100}%`, background: STATUS[statusOf(value)] }} />
    </div>
  )
}

function Split({ parts }: { parts: [string, number, string][] }) {
  const total = parts.reduce((s, [, v]) => s + v, 0) || 1
  return (
    <div>
      <div className="flex h-2.5 gap-0.5 overflow-hidden rounded-sm">
        {parts.map(([label, v, color]) => (
          <div key={label} style={{ width: `${(v / total) * 100}%`, background: color }} />
        ))}
      </div>
      <ul className="mt-1.5 space-y-0.5">
        {parts.map(([label, v, color]) => (
          <li key={label} className="flex items-center justify-between gap-2 text-xs text-[var(--ink-1)]">
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm" style={{ background: color }} />
              {label}
            </span>
            <span className="tabular-nums">
              {fmt(v / 1000, 1)} тыс. м³ · {pct(v / total)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function StatusLegend({ kind }: { kind: keyof typeof STATUS_LABEL }) {
  const ranges: Record<Status, string> = { good: '< 60 %', warning: '60–80 %', serious: '80–95 %', critical: '≥ 95 %' }
  return (
    <ul className="mt-3 grid grid-cols-2 gap-x-2 gap-y-0.5 text-[11px] text-[var(--ink-2)]">
      {(Object.keys(STATUS) as Status[]).map((s) => (
        <li key={s} className="flex items-center gap-1">
          <span style={{ color: STATUS[s] }} aria-hidden>
            {STATUS_ICON[s]}
          </span>
          {STATUS_LABEL[kind][s]} {ranges[s]}
        </li>
      ))}
    </ul>
  )
}

function Rows({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="mt-2 divide-y divide-[var(--line)] text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="flex justify-between gap-3 py-1">
          <dt className="text-[var(--ink-2)]">{k}</dt>
          <dd className="text-right tabular-nums text-[var(--ink-1)]">{v}</dd>
        </div>
      ))}
    </dl>
  )
}

const Heading = ({ children }: { children: ReactNode }) => (
  <h3 className="mb-1.5 mt-4 text-xs font-semibold uppercase tracking-wide text-[var(--ink-2)]">{children}</h3>
)
const Note = ({ children }: { children: ReactNode }) => <p className="mt-3 text-xs text-[var(--ink-2)]">{children}</p>
