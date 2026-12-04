import { useEffect, useState } from 'react'
import { PEAK_HOUR, hourLabel } from '../lib/profiles'

const STEP_MS = 1600

const phase = (h: number) =>
  h === PEAK_HOUR.traffic ? 'вечерний час пик дорог'
  : h === PEAK_HOUR.load ? 'пик электросети'
  : h >= 7 && h <= 9 ? 'утренний час пик'
  : h >= 22 || h < 6 ? 'ночь'
  : 'день'

/** Hour of a typical July weekday that drives traffic, grid load and solar output. */
export function Timeline({ hour, onHour }: { hour: number; onHour: (h: number) => void }) {
  const [playing, setPlaying] = useState(false)

  useEffect(() => {
    if (!playing) return
    const id = setInterval(() => onHour((hour + 1) % 24), STEP_MS)
    return () => clearInterval(id)
  }, [playing, hour, onHour])

  return (
    <div className="panel flex w-[min(34rem,calc(100vw-2rem))] items-center gap-3 px-4 py-2.5">
      <button
        className="chip w-9 shrink-0"
        onClick={() => setPlaying(!playing)}
        aria-label={playing ? 'Пауза' : 'Воспроизвести сутки'}
        title={playing ? 'Пауза' : 'Воспроизвести сутки'}
      >
        {playing ? '❚❚' : '▶'}
      </button>
      <div className="w-24 shrink-0">
        <div className="text-lg font-semibold tabular-nums leading-tight text-[var(--ink-1)]">{hourLabel(hour)}</div>
        <div className="truncate text-[11px] text-[var(--ink-2)]">{phase(hour)}</div>
      </div>
      <input
        type="range"
        min={0}
        max={23}
        step={1}
        value={hour}
        onChange={(e) => onHour(Number(e.target.value))}
        className="w-full accent-[var(--accent)]"
        aria-label="Час суток"
      />
      <span className="shrink-0 text-[11px] text-[var(--ink-2)]">июль, будни</span>
    </div>
  )
}
