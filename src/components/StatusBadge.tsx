import { STATUS, STATUS_ICON, STATUS_LABEL, statusOf } from '../map/palette'

/** Load status: icon + label, never color alone. */
export function StatusBadge({ load, kind = 'traffic' }: { load: number; kind?: keyof typeof STATUS_LABEL }) {
  const s = statusOf(load)
  return (
    <span className="inline-flex items-center gap-1 text-xs text-[var(--ink-2)]">
      <span style={{ color: STATUS[s] }} aria-hidden>
        {STATUS_ICON[s]}
      </span>
      {STATUS_LABEL[kind][s]}
    </span>
  )
}
