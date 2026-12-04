import { fmt } from '../lib/format'
import { LOD_LEVELS, type lodAt } from '../map/lod'

/** Current level of detail and what is loaded for it. */
export function LodBadge({ lod, zoom, blocks, cached }: { lod: ReturnType<typeof lodAt>; zoom: number; blocks: number; cached: number }) {
  return (
    <div className="panel max-w-72 px-3 py-1.5 text-[11px] text-[var(--ink-2)]" title={LOD_LEVELS.map((l) => `LOD ${l.level}: ${l.label} — ${l.detail}`).join('\n')}>
      <span className="font-semibold text-[var(--ink-1)]">
        LOD {lod.level} · {lod.label}
      </span>{' '}
      · масштаб {fmt(zoom, 1)}
      <div>{lod.detail}</div>
      {lod.level >= 3 && <div>Кварталов LOD 3 в кадре: {blocks}, в кэше: {cached}</div>}
    </div>
  )
}
