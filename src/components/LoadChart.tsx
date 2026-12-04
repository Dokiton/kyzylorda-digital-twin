import { useState } from 'react'
import { tone, type Theme } from '../config'
import { fmt } from '../lib/format'
import { hourLabel } from '../lib/profiles'

export interface Series {
  label: string
  values: number[] // one per hour, 0–23
}

// Categorical slots 1–3 of the reference palette, stepped per theme.
const SERIES = { light: ['#257de0', '#f47230', '#00b894'], dark: ['#338ced', '#e76624', '#00a888'] }
const GRID = { light: '#e7e7e7', dark: '#303030' }
const [W, H] = [276, 140]
const PAD = { left: 30, right: 8, top: 8, bottom: 18 }

const niceMax = (v: number) => {
  const step = 10 ** Math.floor(Math.log10(v || 1))
  return Math.ceil(v / step) * step
}

/** Daily curves, MW, on one axis (below zero: rooftop surplus); current-hour marker, hover tooltip. */
export function LoadChart({ series, hour, theme }: { series: Series[]; hour: number; theme: Theme }) {
  const [hover, setHover] = useState<number | null>(null)
  const colors = SERIES[tone(theme)]
  const values = series.flatMap((s) => s.values)
  const max = niceMax(Math.max(...values))
  const min = Math.min(...values) < 0 ? -niceMax(-Math.min(...values)) : 0
  const x = (h: number) => PAD.left + (h / 23) * (W - PAD.left - PAD.right)
  const y = (v: number) => H - PAD.bottom - ((v - min) / (max - min)) * (H - PAD.top - PAD.bottom)
  const ticks = min < 0 ? [min, 0, max] : [0, max / 2, max]
  const shown = hover ?? hour

  return (
    <figure className="m-0">
      <ul className="mb-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-[var(--ink-2)]">
        {series.map((s, i) => (
          <li key={s.label} className="flex items-center gap-1.5">
            <span className="h-0.5 w-3 rounded" style={{ background: colors[i] }} />
            {s.label}
          </li>
        ))}
      </ul>
      <div className="relative">
        <svg
          width={W}
          height={H}
          role="img"
          aria-label={`Суточный график, МВт: ${series.map((s) => s.label).join(', ')}`}
          onMouseMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            const h = Math.round(((e.clientX - r.left - PAD.left) / (W - PAD.left - PAD.right)) * 23)
            setHover(Math.max(0, Math.min(23, h)))
          }}
          onMouseLeave={() => setHover(null)}
        >
          {ticks.map((t) => (
            <g key={t}>
              <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} stroke={t === 0 ? 'var(--ink-2)' : GRID[tone(theme)]} strokeOpacity={t === 0 ? 0.5 : 1} />
              <text x={PAD.left - 4} y={y(t) + 3} textAnchor="end" fontSize="10" fill="var(--ink-2)">
                {fmt(t)}
              </text>
            </g>
          ))}
          {[0, 6, 12, 18, 23].map((h) => (
            <text key={h} x={x(h)} y={H - 4} textAnchor="middle" fontSize="10" fill="var(--ink-2)">
              {h}
            </text>
          ))}
          <line x1={x(hour)} x2={x(hour)} y1={PAD.top} y2={H - PAD.bottom} stroke="var(--ink-2)" strokeDasharray="3 3" />
          {series.map((s, i) => (
            <polyline
              key={s.label}
              points={s.values.map((v, h) => `${x(h)},${y(v)}`).join(' ')}
              fill="none"
              stroke={colors[i]}
              strokeWidth={2}
              strokeLinejoin="round"
            />
          ))}
          {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={H - PAD.bottom} stroke="var(--ink-1)" strokeOpacity={0.4} />}
          {series.map((s, i) => (
            <circle key={s.label} cx={x(shown)} cy={y(s.values[shown])} r={4} fill={colors[i]} stroke="var(--surface)" strokeWidth={2} />
          ))}
        </svg>
        {hover !== null && (
          <div
            className="panel pointer-events-none absolute top-1 px-2 py-1 text-[11px] text-[var(--ink-1)]"
            style={{ left: x(hover) > W / 2 ? x(hover) - 148 : x(hover) + 8, width: 140 }}
          >
            <div className="font-semibold tabular-nums">{hourLabel(hover)}</div>
            {series.map((s, i) => (
              <div key={s.label} className="flex items-center justify-between gap-2 tabular-nums">
                <span className="flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full" style={{ background: colors[i] }} />
                  {s.label.split(',')[0]}
                </span>
                {fmt(s.values[hover], 1)}
              </div>
            ))}
          </div>
        )}
      </div>
    </figure>
  )
}
