import type { ReactNode } from 'react'
import { fmt } from '../lib/format'
import { hourLabel } from '../lib/profiles'
import { EMERGENCY_COLORS, FACILITY_COLOR } from '../map/deck/emergencyLayers'
import {
  ASSEMBLY_CAPACITY, INCIDENTS, PROFILE_LABEL, type DriveRoute, type EmergencyResult, type Facility, type IncidentKind, type Profile,
} from '../sim/emergency'

export type EmergencyTool = 'incident' | 'block' | null

interface Props {
  loading: boolean
  tool: EmergencyTool
  kind: IncidentKind
  radius: number
  profile: Profile
  blocked: number
  hour: number
  result?: EmergencyResult
  facilities: Facility[]
  onTool: (t: EmergencyTool) => void
  onKind: (k: IncidentKind) => void
  onRadius: (r: number) => void
  onProfile: (p: Profile) => void
  onClear: () => void
}

const STATION_NAME: Record<string, string> = { fire: 'Пожарная часть', hospital: 'Больница' }
const name = (f: Facility) => f.nm ?? STATION_NAME[f.kind] ?? 'Объект'

export function EmergencyPanel(p: Props) {
  if (p.loading) return <p className="text-sm text-[var(--ink-2)]">Загрузка улично-дорожной сети и служб из OSM…</p>
  const r = p.result
  return (
    <div className="space-y-4">
      <Section title="Происшествие">
        <div className="grid grid-cols-3 gap-1">
          {(Object.keys(INCIDENTS) as IncidentKind[]).map((k) => (
            <button key={k} className={`chip ${p.kind === k ? 'chip--on' : ''}`} onClick={() => p.onKind(k)}>
              {INCIDENTS[k].label}
            </button>
          ))}
        </div>
        <label className="mt-2 block">
          <span className="flex justify-between text-xs">
            <span className="text-[var(--ink-2)]">Зона эвакуации</span>
            <span className="tabular-nums text-[var(--ink-1)]">{fmt(p.radius)} м</span>
          </span>
          <input type="range" min={50} max={1500} step={25} value={p.radius} onChange={(e) => p.onRadius(Number(e.target.value))} className="w-full accent-[var(--accent)]" />
        </label>
        <div className="mt-1 grid grid-cols-2 gap-1">
          <button className={`chip ${p.tool === 'incident' ? 'chip--on' : ''}`} onClick={() => p.onTool(p.tool === 'incident' ? null : 'incident')}>
            📍 Указать место
          </button>
          <button className={`chip ${p.tool === 'block' ? 'chip--on' : ''}`} onClick={() => p.onTool(p.tool === 'block' ? null : 'block')}>
            ⛔ Перекрыть улицу
          </button>
        </div>
        {p.tool && (
          <p className="mt-1 text-xs text-[var(--ink-1)]">
            {p.tool === 'incident' ? 'Кликните по карте в месте происшествия.' : 'Кликайте по улицам, чтобы перекрыть или открыть их.'}
          </p>
        )}
        {(r || p.blocked > 0) && (
          <button className="chip mt-1 w-full" onClick={p.onClear}>
            Сбросить происшествие и перекрытия
          </button>
        )}
      </Section>

      {!r ? (
        <p className="text-xs text-[var(--ink-2)]">
          Укажите место происшествия — система построит зону, маршруты эвакуации для пешеходов и маломобильных людей и
          маршрут пожарного расчёта с учётом пробок в {hourLabel(p.hour)}.
        </p>
      ) : (
        <>
          <Section title={`Последствия в ${hourLabel(p.hour)}`}>
            <Rows
              rows={[
                ['Людей в зоне (оценка)', fmt(r.people)],
                ['Зданий в зоне', fmt(r.buildings)],
                ['Перекрыто улиц', fmt(p.blocked)],
              ]}
            />
          </Section>

          <Section title="Эвакуация пешком">
            <div className="mb-2 grid grid-cols-2 gap-1">
              {(Object.keys(PROFILE_LABEL) as Profile[]).map((pr) => (
                <button key={pr} className={`chip ${p.profile === pr ? 'chip--on' : ''}`} onClick={() => p.onProfile(pr)}>
                  {PROFILE_LABEL[pr]}
                </button>
              ))}
            </div>
            <Rows
              rows={(Object.keys(PROFILE_LABEL) as Profile[]).map((pr) => [
                <Swatch color={EMERGENCY_COLORS[pr]}>{PROFILE_LABEL[pr]}, 95 % людей</Swatch>,
                r.evacuation[pr].unreachable > 0
                  ? `${fmt(r.evacuation[pr].p95Minutes)} мин · ${fmt(r.evacuation[pr].unreachable)} без маршрута`
                  : `${fmt(r.evacuation[pr].p95Minutes)} мин`,
              ])}
            />
            <p className="mt-1 text-xs text-[var(--ink-2)]">Маломобильные: 0,6 м/с, без лестниц и грунтовых троп.</p>
          </Section>

          <Section title="Пункты сбора">
            <ul className="divide-y divide-[var(--line)] text-xs">
              {r.assembly.map((f) => {
                const n = r.arrivals.get(f.id) ?? 0
                const over = n > ASSEMBLY_CAPACITY
                return (
                  <li key={f.id} className="flex justify-between gap-2 py-1">
                    <span className="truncate text-[var(--ink-1)]">{f.nm ?? (f.sub === 'stadium' ? 'Стадион' : f.sub === 'square' ? 'Площадь' : 'Парк / сквер')}</span>
                    <span className="shrink-0 tabular-nums" style={{ color: over ? 'var(--bad-ink)' : 'var(--ink-1)' }}>
                      {over ? '▲ ' : ''}
                      {fmt(n)} чел.
                    </span>
                  </li>
                )
              })}
            </ul>
            <p className="mt-1 text-xs text-[var(--ink-2)]">
              Утверждённых пунктов сбора ГО и ЧС в OSM нет: это кандидаты — парки, стадионы, площади вне зоны. Вместимость{' '}
              {fmt(ASSEMBLY_CAPACITY)} чел. — допущение; ▲ — переполнение.
            </p>
          </Section>

          <Section title="Спасательные службы">
            <Rows
              rows={[
                [<Swatch color={EMERGENCY_COLORS.rescue}>Пожарный расчёт</Swatch>, drive(r.rescue)],
                [<Swatch color={EMERGENCY_COLORS.alternative}>Альтернативный маршрут</Swatch>, drive(r.alternative)],
                [<Swatch color={EMERGENCY_COLORS.hospital}>До больницы</Swatch>, drive(r.hospital)],
              ]}
            />
            {r.rescue && <p className="mt-1 text-xs text-[var(--ink-2)]">Выезд: {name(r.rescue.facility)}. Скорости магистралей — из модели трафика.</p>}
          </Section>
        </>
      )}

      <Section title="Условные знаки">
        <ul className="grid grid-cols-2 gap-x-2 gap-y-1 text-xs text-[var(--ink-1)]">
          <li><Swatch color={FACILITY_COLOR.fire}>Пожарные части</Swatch></li>
          <li><Swatch color={FACILITY_COLOR.hospital}>Больницы, клиники</Swatch></li>
          <li><Swatch color={FACILITY_COLOR.police}>Полиция</Swatch></li>
          <li><Swatch color={FACILITY_COLOR.open_space}>Пункты сбора</Swatch></li>
          <li><Swatch color={EMERGENCY_COLORS.blocked}>Перекрытые улицы</Swatch></li>
          <li><Swatch color="#fbb315">Происшествие</Swatch></li>
        </ul>
      </Section>

      <p className="text-xs text-[var(--ink-2)]">
        Внутренние пути, лестницы и пожарные выходы зданий система не строит: нужны поэтажные планы или проверенные
        обследования. Люди выходят к ближайшей улице от своего здания — это допущение. Маршруты по улицам и тропам —
        OpenStreetMap.
      </p>
    </div>
  )
}

const drive = (d?: DriveRoute) => (d ? `${fmt(d.minutes, 1)} мин · ${fmt(d.km, 1)} км` : 'нет маршрута')

function Swatch({ color, children }: { color: string; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: color }} />
      {children}
    </span>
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

function Rows({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <dl className="divide-y divide-[var(--line)] text-sm">
      {rows.map(([k, v], i) => (
        <div key={i} className="flex justify-between gap-3 py-1">
          <dt className="text-[var(--ink-2)]">{k}</dt>
          <dd className="text-right tabular-nums text-[var(--ink-1)]">{v}</dd>
        </div>
      ))}
    </dl>
  )
}
