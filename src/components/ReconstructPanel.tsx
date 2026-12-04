import { useEffect, useRef, useState } from 'react'
import { aiAvailable, describeError } from '../ai/claude'
import { MATERIAL_LABEL, ROOF_LABEL, neighborsOf, preparePhoto, reconstructBuilding, type Photo, type Reconstruction } from '../ai/reconstruct'
import { VERIFICATION } from '../map/palette'
import type { Building } from '../types'

const MAX_PHOTOS = 6
const CONFIDENCE = { high: 'высокая', medium: 'средняя', low: 'низкая' }

interface Props {
  building: Building
  byId: Map<number, Building>
  record?: Reconstruction
  footprint: (b: Building) => Promise<[number, number][] | undefined>
  onSave: (r: Reconstruction) => void
  onRemove: (id: number) => void
}

/** AI reconstruction of the selected building from the user's photos. */
export function ReconstructPanel({ building, byId, record, footprint, onSave, onRemove }: Props) {
  const [photos, setPhotos] = useState<Photo[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [online, setOnline] = useState<boolean | null>(null)
  const abort = useRef<AbortController | null>(null)

  useEffect(() => {
    aiAvailable().then(setOnline)
  }, [])
  // A different building starts from a clean slate.
  useEffect(() => {
    setPhotos([])
    setError(null)
    abort.current?.abort()
  }, [building.id])

  async function addFiles(files: FileList | null) {
    if (!files) return
    setError(null)
    try {
      const added = await Promise.all([...files].filter((f) => f.type.startsWith('image/')).map(preparePhoto))
      setPhotos((p) => [...p, ...added].slice(0, MAX_PHOTOS))
    } catch {
      setError('Не удалось прочитать изображение.')
    }
  }

  async function run() {
    setBusy(true)
    setError(null)
    abort.current = new AbortController()
    try {
      const ring = await footprint(building).catch(() => undefined)
      const r = await reconstructBuilding(building, neighborsOf(building, byId.values()), photos, ring, abort.current.signal)
      onSave(r)
      setPhotos([])
    } catch (e) {
      if (!abort.current?.signal.aborted) setError(describeError(e))
    } finally {
      setBusy(false)
    }
  }

  const apply = (floors: number, roof: Reconstruction['roof_shape']) =>
    record && onSave({ ...record, floors, wall_height_m: Math.round(floors * 3.1 * 10) / 10, roof_shape: roof, status: 'assumed', date: new Date().toISOString() })

  return (
    <section className="mt-3 border-t border-[var(--line)] pt-3">
      <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-[var(--ink-2)]">AI-реконструкция по фото</h3>

      {record && <Result r={record} onApply={apply} onRemove={() => onRemove(record.id)} />}

      {online === false ? (
        <p className="text-xs text-[var(--ink-2)]">Нужен ключ Claude API: задайте ANTHROPIC_API_KEY в файле .env.local и перезапустите сервер.</p>
      ) : (
        <>
          <p className="mb-2 text-xs text-[var(--ink-2)]">
            Загрузите 1–{MAX_PHOTOS} фото здания с разных сторон. ИИ отберёт снимки именно этого здания, посчитает этажи, определит крышу и фасад. Результат помечается как реконструированный, а не подтверждённый.
          </p>
          <label className="chip chip--sm inline-block">
            + Фото
            <input type="file" accept="image/*" multiple className="hidden" disabled={busy} onChange={(e) => addFiles(e.target.files)} />
          </label>
          {photos.length > 0 && (
            <div className="mt-2 grid grid-cols-3 gap-1">
              {photos.map((p, i) => (
                <button key={i} title={`Убрать ${p.name}`} className="relative" disabled={busy} onClick={() => setPhotos((ps) => ps.filter((_, j) => j !== i))}>
                  <img src={p.url} alt={p.name} className="h-16 w-full rounded object-cover" />
                  <span className="absolute left-1 top-0.5 text-[10px] font-semibold text-white drop-shadow">{i + 1}</span>
                </button>
              ))}
            </div>
          )}
          <div className="mt-2 flex gap-1">
            <button className="chip chip--on" disabled={!photos.length || busy || !online} onClick={run}>
              {busy ? 'Анализ фото…' : record ? 'Реконструировать заново' : 'Реконструировать'}
            </button>
            {busy && (
              <button className="chip" onClick={() => abort.current?.abort()}>
                Отмена
              </button>
            )}
          </div>
          {error && <p className="mt-2 text-xs text-[var(--bad-ink)]">{error}</p>}
        </>
      )}
    </section>
  )
}

function Result({ r, onApply, onRemove }: { r: Reconstruction; onApply: (floors: number, roof: Reconstruction['roof_shape']) => void; onRemove: () => void }) {
  const status = VERIFICATION[r.status]
  const rows: [string, string][] = [
    ['Фото этого здания', `${r.usedPhotos} из ${r.photoCount}`],
    ['Этажность', r.floors ? `${r.floors} эт. · ${r.wall_height_m} м до карниза` : 'не определена'],
    ['Крыша', ROOF_LABEL[r.roof_shape]],
    ['Фасад', MATERIAL_LABEL[r.facade_material]],
    ['Окон на этаж / входов', `${r.windows_per_floor || '—'} / ${r.entrances || '—'}`],
    ['Уверенность', CONFIDENCE[r.confidence]],
  ]
  return (
    <div className="mb-3 text-xs text-[var(--ink-1)]">
      <div className="mb-1 flex items-center gap-1.5">
        <span className="h-2.5 w-2.5 rounded-sm" style={{ background: status.color }} />
        <span className="font-semibold">{status.label}</span>
        {/^#[0-9a-f]{6}$/i.test(r.facade_color) && <span className="ml-auto h-3 w-6 rounded-sm border border-[var(--ring)]" style={{ background: r.facade_color }} title={`Цвет фасада ${r.facade_color}`} />}
      </div>
      <p className="mb-1.5 text-[var(--ink-2)]">{r.summary}</p>
      <dl className="divide-y divide-[var(--line)]">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-2 py-0.5">
            <dt className="text-[var(--ink-2)]">{k}</dt>
            <dd className="text-right tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      <details className="mt-1.5">
        <summary className="cursor-pointer text-[var(--ink-2)]">Как получено</summary>
        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[var(--ink-2)]">
          {r.photos.map((p) => (
            <li key={p.index}>
              Фото {p.index}: {p.shows_target ? '✓' : '✗'} {p.note}
            </li>
          ))}
          {r.floors_evidence && <li>Этажи: {r.floors_evidence}</li>}
          {r.elements.length > 0 && <li>Элементы: {r.elements.join(', ')}</li>}
          {r.hidden_parts && <li>Не видно: {r.hidden_parts}</li>}
          {r.neighbor_inference && <li>По соседям: {r.neighbor_inference}</li>}
          {r.missing_data.length > 0 && <li>Для подтверждения нужно: {r.missing_data.join('; ')}</li>}
        </ul>
      </details>
      {r.alternatives.length > 0 && (
        <div className="mt-1.5">
          <div className="text-[var(--ink-2)]">Другие варианты:</div>
          {r.alternatives.map((a, i) => (
            <div key={i} className="mt-0.5 flex items-start gap-1">
              <button className="chip chip--sm shrink-0" title="Принять как предположительную геометрию" onClick={() => onApply(a.floors, a.roof_shape)}>
                {a.floors} эт., {ROOF_LABEL[a.roof_shape]}
              </button>
              <span className="text-[var(--ink-2)]">{a.rationale}</span>
            </div>
          ))}
        </div>
      )}
      <button className="chip chip--sm mt-2" onClick={onRemove}>
        Удалить реконструкцию
      </button>
    </div>
  )
}
