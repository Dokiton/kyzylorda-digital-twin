import type { ReactNode } from 'react'
import { fmt } from '../lib/format'
import { dailyMwh, peakOf } from '../lib/energy'
import { PEAK_HOUR } from '../lib/profiles'
import { BASELINE, NODE_LABEL, type Evaluation, type NodeId, type Scenario, type TwinState } from '../sim/engine'

export type PresetId = 'district' | 'bridge' | 'solar' | 'green'
export const PRESETS: { id: PresetId; label: string; scenario: Scenario }[] = [
  { id: 'district', label: 'Новый ЖК +15 000', scenario: { ...BASELINE, newResidents: 15000 } },
  { id: 'bridge', label: 'Ремонт моста', scenario: { ...BASELINE, closure: { bridge: 'bridge-central', lanes: 2 } } },
  { id: 'solar', label: 'Солнце на крышах', scenario: { ...BASELINE, solarAdoption: 0.3, storageHours: 2 } },
  { id: 'green', label: 'Умный полив и зелень', scenario: { ...BASELINE, greening: 1, smartIrrigation: true } },
]

export const BRIDGES: [string, string, number][] = [
  ['bridge-central', 'Центральный', 4],
  ['bridge-m32', 'М-32', 2],
]

interface Props {
  draft: Scenario
  pending: boolean
  base: TwinState
  now: TwinState
  recomputed: Evaluation['recomputed']
  onChange: (s: Scenario) => void
  onPreset: (id: PresetId) => void
}

export function ScenarioPanel({ draft, pending, base, now, recomputed, onChange, onPreset }: Props) {
  const set = (patch: Partial<Scenario>) => onChange({ ...draft, ...patch })
  const lanes = BRIDGES.find(([id]) => id === draft.closure.bridge)?.[2] ?? 4

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-1">
        {PRESETS.map((p) => (
          <button key={p.id} className="chip" onClick={() => onPreset(p.id)}>
            {p.label}
          </button>
        ))}
      </div>
      <button className="chip w-full" onClick={() => onChange(BASELINE)} disabled={JSON.stringify(draft) === JSON.stringify(BASELINE)}>
        Сбросить к текущему городу
      </button>

      <Section title="1. Новый ЖК на Левом берегу">
        <Slider
          label="Новые жители"
          value={draft.newResidents}
          min={0}
          max={30000}
          step={500}
          shown={`+${fmt(draft.newResidents)}${now.district.length ? ` · ${now.district.length} зданий` : ''}`}
          onChange={(v) => set({ newResidents: v })}
        />
      </Section>

      <Section title="2. Ремонт моста">
        <div className="mb-2 grid grid-cols-2 gap-1" role="radiogroup" aria-label="Мост">
          {BRIDGES.map(([id, label, max]) => (
            <button
              key={id}
              role="radio"
              aria-checked={draft.closure.bridge === id}
              className={`chip ${draft.closure.bridge === id ? 'chip--on' : ''}`}
              onClick={() => set({ closure: { bridge: id, lanes: Math.min(draft.closure.lanes, max) } })}
            >
              {label}
            </button>
          ))}
        </div>
        <Slider
          label="Закрыто полос"
          value={draft.closure.lanes}
          min={0}
          max={lanes}
          step={1}
          shown={draft.closure.lanes >= lanes ? 'мост закрыт' : `${draft.closure.lanes} из ${lanes}`}
          onChange={(v) => set({ closure: { ...draft.closure, lanes: v } })}
        />
      </Section>

      <Section title="3. Солнечные панели на крышах">
        <Slider
          label="Охват пригодных крыш"
          value={Math.round(draft.solarAdoption * 100)}
          min={0}
          max={100}
          step={5}
          shown={`${Math.round(draft.solarAdoption * 100)} % · ${fmt(now.energy.solarMwp * draft.solarAdoption)} МВт пик`}
          onChange={(v) => set({ solarAdoption: v / 100 })}
        />
        <Slider
          label="Накопители"
          value={draft.storageHours}
          min={0}
          max={4}
          step={0.5}
          shown={`${fmt(draft.storageHours, 1)} ч · ${fmt(now.energy.solarMwp * draft.solarAdoption * draft.storageHours)} МВт·ч`}
          onChange={(v) => set({ storageHours: v })}
        />
      </Section>

      <Section title="4. Умный полив и зелёный пояс">
        <Slider
          label="Озеленение горячих кварталов"
          value={Math.round(draft.greening * 100)}
          min={0}
          max={100}
          step={5}
          shown={`${Math.round(draft.greening * 100)} %`}
          onChange={(v) => set({ greening: v / 100 })}
        />
        <label className="mt-2 flex cursor-pointer items-center gap-2 text-sm text-[var(--ink-1)]">
          <input
            type="checkbox"
            checked={draft.smartIrrigation}
            onChange={(e) => set({ smartIrrigation: e.target.checked })}
            className="accent-[var(--accent)]"
          />
          Умный полив: капельный, датчики влажности
        </label>
      </Section>

      <Section title={pending ? 'Итог сценария · пересчёт…' : 'Итог сценария'}>
        <Outcome base={base} now={now} />
      </Section>

      <Section title="Граф пересчёта">
        <DependencyGraph recomputed={recomputed} />
        <p className="mt-1 text-xs text-[var(--ink-2)]">
          Изменение рычага пересчитывает только зависимые узлы; подсвечены узлы последнего пересчёта.
        </p>
      </Section>
    </div>
  )
}

function Slider(p: { label: string; value: number; min: number; max: number; step: number; shown: string; onChange: (v: number) => void }) {
  return (
    <label className="mt-1 block">
      <span className="flex justify-between gap-2 text-xs">
        <span className="text-[var(--ink-2)]">{p.label}</span>
        <span className="tabular-nums text-[var(--ink-1)]">{p.shown}</span>
      </span>
      <input
        type="range"
        min={p.min}
        max={p.max}
        step={p.step}
        value={p.value}
        onChange={(e) => p.onChange(Number(e.target.value))}
        className="w-full accent-[var(--accent)]"
      />
    </label>
  )
}

export interface Metric {
  label: string
  value: (t: TwinState) => number
  digits?: number
  unit: string
  lowerIsBetter?: boolean
  absolute?: string // unit of an absolute delta (percentage points, °C), else a relative one
}

const bridge = (id: string) => (t: TwinState) => (t.traffic.bridges.find((b) => b.id === id)?.load ?? 0) * 100

export const METRICS: Metric[] = [
  { label: 'Жителей', value: (t) => t.kpi.residents, unit: '' },
  { label: 'Центральный мост', value: bridge('bridge-central'), unit: '%', lowerIsBetter: true, absolute: 'п.п.' },
  { label: 'Мост М-32', value: bridge('bridge-m32'), unit: '%', lowerIsBetter: true, absolute: 'п.п.' },
  { label: 'Поездка по сети', value: (t) => t.totals.avgTripMin, digits: 1, unit: 'мин', lowerIsBetter: true },
  { label: 'Время в пути, все', value: (t) => t.totals.vehHours, unit: 'авт·ч', lowerIsBetter: true },
  { label: 'CO₂ транспорта', value: (t) => t.totals.co2Tonnes, digits: 1, unit: 'т/ч', lowerIsBetter: true },
  { label: 'Пик потребления', value: (t) => peakOf(t.energy.demand), digits: 1, unit: 'МВт', lowerIsBetter: true },
  { label: 'Пик на сеть и ТЭЦ', value: (t) => peakOf(t.energy.net), digits: 1, unit: 'МВт', lowerIsBetter: true },
  { label: 'От сети и ТЭЦ', value: (t) => dailyMwh(t.energy.net), unit: 'МВт·ч/сут', lowerIsBetter: true },
  { label: 'Питьевая вода', value: (t) => t.water.potable / 1000, digits: 1, unit: 'тыс. м³', lowerIsBetter: true },
  { label: 'Полив', value: (t) => t.water.irrigation / 1000, digits: 1, unit: 'тыс. м³', lowerIsBetter: true },
  { label: 'Тепловой остров', value: (t) => t.water.meanTemp, digits: 1, unit: '°C', lowerIsBetter: true, absolute: '' },
  { label: 'Застройка ≥ 37 °C', value: (t) => t.water.hotShare * 100, unit: '%', lowerIsBetter: true, absolute: 'п.п.' },
]

function Outcome({ base, now }: { base: TwinState; now: TwinState }) {
  return (
    <table className="w-full text-xs tabular-nums">
      <thead>
        <tr className="text-[var(--ink-2)]">
          <th className="pb-1 text-left font-normal">{`час пик ${PEAK_HOUR.traffic}:00, сутки`}</th>
          <th className="pb-1 text-right font-normal">сейчас</th>
          <th className="pb-1 text-right font-normal">сценарий</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-[var(--line)]">
        {METRICS.map((m) => {
          const [b, n] = [m.value(base), m.value(now)]
          return (
            <tr key={m.label}>
              <td className="py-1 pr-1 text-[var(--ink-2)]">
                {m.label}
                {m.unit && <span className="text-[10px]"> {m.unit}</span>}
              </td>
              <td className="py-1 text-right text-[var(--ink-2)]">{fmt(b, m.digits)}</td>
              <td className="py-1 text-right text-[var(--ink-1)]">
                {fmt(n, m.digits)} <Delta base={b} now={n} lowerIsBetter={m.lowerIsBetter} unit={m.absolute} digits={m.digits} />
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

interface DeltaProps {
  base: number
  now: number
  lowerIsBetter?: boolean
  unit?: string // show the absolute difference in this unit instead of a relative change
  digits?: number
}

/** Change against the current city: arrow + sign, colored only when it is better or worse. */
export function Delta({ base, now, lowerIsBetter, unit, digits = 0 }: DeltaProps) {
  const rel = base ? (now - base) / Math.abs(base) : now ? 1 : 0
  if (Math.abs(rel) < 0.005) return null
  const better = lowerIsBetter === undefined ? undefined : (now < base) === lowerIsBetter
  const color = better === undefined ? 'var(--ink-2)' : better ? 'var(--good-ink)' : 'var(--bad-ink)'
  const size = unit === undefined ? `${fmt(Math.abs(rel) * 100)}%` : `${fmt(Math.abs(now - base), digits)}${unit ? ` ${unit}` : ''}`
  return (
    <span className="ml-0.5 whitespace-nowrap text-[10px]" style={{ color }}>
      {now > base ? '▲ +' : '▼ −'}
      {size}
    </span>
  )
}

// Rows of the recalculation graph, top to bottom; edges follow the engine's dependencies.
const GRAPH: { id: NodeId; col: number; row: number }[] = [
  { id: 'district', col: 1, row: 0 },
  { id: 'stock', col: 1, row: 1 },
  { id: 'buildings', col: 0, row: 2 },
  { id: 'traffic', col: 2, row: 2 },
  { id: 'energy', col: 0, row: 3 },
  { id: 'water', col: 1, row: 3 },
  { id: 'totals', col: 2, row: 3 },
  { id: 'kpi', col: 1, row: 4 },
]
const EDGES: [NodeId, NodeId][] = [
  ['district', 'stock'], ['stock', 'buildings'], ['stock', 'traffic'], ['buildings', 'energy'],
  ['buildings', 'water'], ['traffic', 'totals'], ['buildings', 'kpi'], ['energy', 'kpi'], ['traffic', 'kpi'],
]
const BOX = { w: 80, h: 30, dx: 88, dy: 42 }

function DependencyGraph({ recomputed }: { recomputed: Evaluation['recomputed'] }) {
  const ms = new Map(recomputed.map((r) => [r.id, r.ms]))
  const at = (id: NodeId) => GRAPH.find((n) => n.id === id)!
  const x = (col: number) => col * BOX.dx
  const y = (row: number) => row * BOX.dy
  return (
    <svg width={256} height={4 * BOX.dy + BOX.h} role="img" aria-label="Граф зависимостей сценарного движка">
      {EDGES.map(([a, b]) => {
        const [p, q] = [at(a), at(b)]
        return (
          <line
            key={a + b}
            x1={x(p.col) + BOX.w / 2}
            y1={y(p.row) + BOX.h}
            x2={x(q.col) + BOX.w / 2}
            y2={y(q.row)}
            stroke={ms.has(a) && ms.has(b) ? 'var(--accent)' : 'var(--line)'}
            strokeWidth={ms.has(a) && ms.has(b) ? 2 : 1}
          />
        )
      })}
      {GRAPH.map((n) => {
        const hot = ms.has(n.id)
        return (
          <g key={n.id} transform={`translate(${x(n.col)},${y(n.row)})`}>
            <rect width={BOX.w} height={BOX.h} rx={6} fill={hot ? 'var(--accent)' : 'var(--surface)'} stroke={hot ? 'var(--accent)' : 'var(--ring)'} />
            <text x={BOX.w / 2} y={13} textAnchor="middle" fontSize="10" fill={hot ? '#fff' : 'var(--ink-1)'}>
              {NODE_LABEL[n.id]}
            </text>
            <text x={BOX.w / 2} y={24} textAnchor="middle" fontSize="9" fill={hot ? '#fff' : 'var(--ink-2)'}>
              {hot ? `${fmt(ms.get(n.id)!)} мс` : 'без изменений'}
            </text>
          </g>
        )
      })}
    </svg>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-[var(--ink-2)]">{title}</h3>
      {children}
    </section>
  )
}

