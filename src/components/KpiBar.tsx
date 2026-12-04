import type { ReactNode } from 'react'
import { fmt } from '../lib/format'
import type { CityKpi } from '../types'
import { Delta } from './ScenarioPanel'
import { StatusBadge } from './StatusBadge'

function Tile({ label, value, unit, foot }: { label: string; value: string; unit: string; foot?: ReactNode }) {
  return (
    <div className="panel min-w-[150px] px-4 py-2.5">
      <div className="text-xs text-[var(--ink-2)]">{label}</div>
      <div className="mt-0.5 flex items-baseline gap-1">
        <span className="text-2xl font-semibold text-[var(--ink-1)]">{value}</span>
        <span className="text-sm text-[var(--ink-2)]">{unit}</span>
      </div>
      {foot && <div className="mt-0.5">{foot}</div>}
    </div>
  )
}

/** City KPIs; with a scenario active, each tile also shows its change against the current city. */
export function KpiBar({ kpi, base }: { kpi: CityKpi; base?: CityKpi }) {
  const vs = (now: number, was: number | undefined, note: ReactNode, unit: string, digits = 1) =>
    was === undefined ? note : (
      <span className="flex items-center gap-1.5 text-xs text-[var(--ink-2)]">
        {note}
        <Delta base={was} now={now} lowerIsBetter unit={unit} digits={digits} />
      </span>
    )
  return (
    <div className="flex flex-wrap gap-2">
      <Tile
        label="Загрузка мостов, час пик"
        value={fmt(kpi.bridgeLoad * 100)}
        unit="%"
        foot={vs(kpi.bridgeLoad * 100, base && base.bridgeLoad * 100, <StatusBadge load={kpi.bridgeLoad} />, 'п.п.', 0)}
      />
      <Tile label="Нагрузка на электросеть" value={fmt(kpi.gridMw, 1)} unit="МВт" foot={vs(kpi.gridMw, base?.gridMw, <Foot>пик на сеть и ТЭЦ</Foot>, 'МВт')} />
      <Tile label="Расход воды" value={fmt(kpi.waterKm3, 1)} unit="тыс. м³/сут" foot={vs(kpi.waterKm3, base?.waterKm3, <Foot>питьевая + полив</Foot>, 'тыс.')} />
      <Tile label="Тепловой остров" value={fmt(kpi.heatTemp, 1)} unit="°C" foot={vs(kpi.heatTemp, base?.heatTemp, <Foot>средняя, июль, день</Foot>, '°C')} />
    </div>
  )
}

const Foot = ({ children }: { children: ReactNode }) => <span className="text-xs text-[var(--ink-2)]">{children}</span>
