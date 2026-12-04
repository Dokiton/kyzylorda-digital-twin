import type { Daylight, Theme } from '../config'
import type { LayerGroups } from '../map/MapView'
import { MATERIAL_LEGEND, MODE_LABEL, SCALES, TYPE_LABEL, VERIFICATION, typeColors } from '../map/palette'
import type { BuildingSource, ColorMode, TypeGroup } from '../types'

const MODES: ColorMode[] = ['realistic', 'height', 'type', 'verified', 'energy', 'solar', 'water', 'heat']
const GROUP_LABEL: Record<keyof LayerGroups, string> = {
  zones: 'Зоны: Левый / Правый берег',
  bridges: 'Мосты через Сырдарью',
  water: 'Река и каналы',
  energy: 'ТЭЦ и подстанции',
  traffic: 'Транспортные потоки',
  heat: 'Тепловая карта (сетка 200 м)',
}

interface Props {
  theme: Theme
  daylight: Daylight
  mode: ColorMode
  source: BuildingSource
  groups: LayerGroups
  tilesAvailable: boolean
  onMode: (m: ColorMode) => void
  onDaylight: (d: Daylight) => void
  onSource: (s: BuildingSource) => void
  onGroups: (g: LayerGroups) => void
}

export function LayerPanel(p: Props) {
  const effectiveMode = p.source === 'tiles' ? 'height' : p.mode
  return (
    <div className="space-y-4">
      <Section title="Раскраска застройки">
        <div className="grid grid-cols-2 gap-1">
          {MODES.map((m) => (
            <button
              key={m}
              disabled={p.source === 'tiles' && m !== 'height'}
              onClick={() => p.onMode(m)}
              className={`chip ${effectiveMode === m ? 'chip--on' : ''}`}
            >
              {MODE_LABEL[m]}
            </button>
          ))}
        </div>
        {p.source === 'tiles' && (
          <p className="mt-2 text-xs text-[var(--ink-2)]">Тайлы OpenFreeMap содержат только высоту — метрики доступны в слое «Двойник».</p>
        )}
        <Legend mode={effectiveMode} theme={p.theme} />
      </Section>

      {p.theme === 'satellite' && (
        <Section title="Освещение">
          <div className="grid grid-cols-2 gap-1">
            {(['day', 'night'] as const).map((d) => (
              <button key={d} className={`chip ${p.daylight === d ? 'chip--on' : ''}`} onClick={() => p.onDaylight(d)}>
                {d === 'day' ? '☀ День' : '☾ Ночь'}
              </button>
            ))}
          </div>
        </Section>
      )}

      <Section title="Слои">
        {(Object.keys(GROUP_LABEL) as (keyof LayerGroups)[]).map((g) => (
          <label key={g} className="flex cursor-pointer items-center gap-2 py-0.5 text-sm text-[var(--ink-1)]">
            <input
              type="checkbox"
              checked={p.groups[g]}
              onChange={(e) => p.onGroups({ ...p.groups, [g]: e.target.checked })}
              className="accent-[var(--accent)]"
            />
            {GROUP_LABEL[g]}
          </label>
        ))}
      </Section>

      <Section title="Источник 3D-зданий">
        <div className="grid grid-cols-2 gap-1">
          <button className={`chip ${p.source === 'twin' ? 'chip--on' : ''}`} onClick={() => p.onSource('twin')}>
            Двойник (OSM)
          </button>
          <button
            className={`chip ${p.source === 'tiles' ? 'chip--on' : ''}`}
            disabled={!p.tilesAvailable}
            onClick={() => p.onSource('tiles')}
          >
            OpenFreeMap
          </button>
        </div>
      </Section>
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-[var(--ink-2)]">{title}</h3>
      {children}
    </section>
  )
}

function Legend({ mode, theme }: { mode: ColorMode; theme: Theme }) {
  if (mode === 'realistic') {
    return (
      <ul className="mt-3 space-y-1.5">
        {MATERIAL_LEGEND.map(([label, colors]) => (
          <li key={label} className="flex items-center gap-2 text-xs text-[var(--ink-1)]">
            <span className="flex shrink-0 gap-0.5">
              {colors.map((c) => (
                <span key={c} className="h-3 w-3 rounded-sm" style={{ background: c }} />
              ))}
            </span>
            {label}
          </li>
        ))}
      </ul>
    )
  }
  if (mode === 'verified') {
    return (
      <ul className="mt-3 space-y-1.5">
        {Object.values(VERIFICATION).map((v) => (
          <li key={v.label} className="flex items-start gap-2 text-xs text-[var(--ink-1)]">
            <span className="mt-0.5 h-3 w-3 shrink-0 rounded-sm" style={{ background: v.color }} />
            <span>
              {v.label}
              <span className="block text-[11px] text-[var(--ink-2)]">{v.note}</span>
            </span>
          </li>
        ))}
      </ul>
    )
  }
  if (mode === 'type') {
    return (
      <ul className="mt-3 space-y-1">
        {(Object.keys(TYPE_LABEL) as TypeGroup[]).map((g) => (
          <li key={g} className="flex items-center gap-2 text-xs text-[var(--ink-1)]">
            <span className="h-3 w-3 rounded-sm" style={{ background: typeColors(theme)[g] }} />
            {TYPE_LABEL[g]}
          </li>
        ))}
      </ul>
    )
  }
  const s = SCALES[mode]
  const colors = s.colors(theme)
  return (
    <div className="mt-3">
      <div className="mb-1 text-xs text-[var(--ink-2)]">
        {s.title}, {s.unit}
      </div>
      <div className="h-2.5 rounded-sm" style={{ background: `linear-gradient(to right, ${colors.join(',')})` }} />
      <div className="mt-1 flex justify-between text-[11px] tabular-nums text-[var(--ink-2)]">
        {s.stops.map((v) => (
          <span key={v}>{v}</span>
        ))}
      </div>
    </div>
  )
}
