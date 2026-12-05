// Side panels of the AI City Planner: comparison, estimate, engineering, transport, sources.
import { useEffect, useState, type ReactNode } from 'react'
import { fmt } from '../lib/format'
import { VARIANTS } from './norms'
import { KIND_COLOR, NET_LABEL } from './PlannerMap'
import type { Company, EstimateLine, Metric, PlanFeature, Project, Suitability, TerrainCheck, Trust, Variant, VariantId } from './types'
import { VARIANT_IDS } from './types'

export const kzt = (v: number) =>
  v >= 1e9 ? `${fmt(v / 1e9, 2)} млрд ₸` : v >= 1e6 ? `${fmt(v / 1e6, 1)} млн ₸` : `${fmt(v)} ₸`

const TRUST: Record<Trust, { label: string; icon: string; color: string; hint: string }> = {
  confirmed: { label: 'Подтверждено', icon: '✓', color: 'var(--good-ink)', hint: 'Взято из источника по ссылке или из данных карты' },
  calculated: { label: 'Расчёт', icon: '∑', color: 'var(--accent)', hint: 'Рассчитано моделью из планировки и указанных норм' },
  assumption: { label: 'Допущение', icon: '≈', color: '#d28e05', hint: 'Рабочее значение без подтверждённого источника' },
}

export function TrustBadge({ trust }: { trust: Trust }) {
  const t = TRUST[trust]
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5 rounded border px-1 text-[10px] leading-4" style={{ color: t.color, borderColor: t.color }} title={t.hint}>
      <span aria-hidden>{t.icon}</span>
      {t.label}
    </span>
  )
}

export const H = ({ children }: { children: ReactNode }) => <h3 className="mb-1.5 mt-3 text-xs font-semibold uppercase tracking-wide text-[var(--ink-2)] first:mt-0">{children}</h3>

function MetricRow({ m }: { m: Metric }) {
  return (
    <div className="flex items-start justify-between gap-2 border-b border-[var(--line)] py-1 text-xs last:border-0" title={m.basis}>
      <span className="text-[var(--ink-2)]">{m.label}</span>
      <span className="flex items-center gap-1.5 text-right text-[var(--ink-1)]">
        <b className="font-semibold">{fmt(m.value, m.value % 1 ? 2 : 0)}</b> {m.unit}
        <TrustBadge trust={m.trust} />
      </span>
    </div>
  )
}

const Metrics = ({ v, keys }: { v: Variant; keys: string[] }) => (
  <div>
    {keys.map((k) => v.metrics[k] && <MetricRow key={k} m={v.metrics[k]} />)}
  </div>
)

// --- Comparison ---------------------------------------------------------------------------------

const COMPARE: [string, string][] = [
  ['buildings', 'Здания'], ['resGfa', 'Жилая площадь, м²'], ['density', 'Плотность, чел./га'], ['greenPerResident', 'Зелень, м²/жит.'],
  ['parkingProvided', 'Машино-мест'], ['power', 'Электричество, кВт'], ['heat', 'Тепло, Гкал/ч'], ['carsPeak', 'Авто в час пик'],
]

export function ComparePanel({ project, variant, onVariant }: { project: Project; variant: VariantId; onVariant: (v: VariantId) => void }) {
  const vs = VARIANT_IDS.filter((id) => project.variants?.[id])
  const min = Math.min(...vs.map((id) => project.variants![id]!.estimate.total))
  return (
    <div>
      {project.review && (
        <section className="mb-3 rounded-md border border-[var(--ring)] p-2">
          <div className="mb-1 flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--ink-2)]">✦ AI-заключение</h3>
          </div>
          <p className="whitespace-pre-wrap text-xs text-[var(--ink-1)]">{project.review.text}</p>
          <p className="mt-1 text-[10px]" style={{ color: project.review.untraced.length ? 'var(--bad-ink)' : 'var(--ink-2)' }}>
            {project.review.untraced.length
              ? `▲ Числа не найдены в расчёте: ${project.review.untraced.map((n) => fmt(n, n % 1 ? 1 : 0)).join(', ')} — не опирайтесь на них.`
              : 'Текст написан моделью по результатам расчёта; все числа в нём сверены с расчётом.'}
          </p>
          {project.review.stale && <p className="mt-0.5 text-[10px] text-[var(--ink-2)]">Заключение написано до изменения ставок сметы: суммы в нём могут не совпадать с текущими.</p>}
        </section>
      )}
      <H>Сравнение вариантов</H>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-[var(--ink-2)]">
              <th className="py-1 text-left font-normal" />
              {vs.map((id) => (
                <th key={id} className="px-1 py-1 text-right">
                  <button className={`chip chip--sm ${variant === id ? 'chip--on' : ''}`} onClick={() => onVariant(id)}>
                    {VARIANTS[id].title}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="text-[var(--ink-1)]">
            <tr className="border-b border-[var(--line)]">
              <td className="py-1 text-[var(--ink-2)]">Смета, всего</td>
              {vs.map((id) => {
                const t = project.variants![id]!.estimate.total
                return (
                  <td key={id} className="px-1 py-1 text-right font-semibold">
                    {kzt(t)}
                    {t > min && <div className="text-[10px] font-normal text-[var(--ink-2)]">+{fmt(((t - min) / min) * 100)} %</div>}
                  </td>
                )
              })}
            </tr>
            <tr className="border-b border-[var(--line)]">
              <td className="py-1 text-[var(--ink-2)]">на жителя</td>
              {vs.map((id) => (
                <td key={id} className="px-1 py-1 text-right">{kzt(project.variants![id]!.estimate.perResidentKzt)}</td>
              ))}
            </tr>
            {COMPARE.map(([k, label]) => (
              <tr key={k} className="border-b border-[var(--line)] last:border-0">
                <td className="py-1 text-[var(--ink-2)]">{label}</td>
                {vs.map((id) => (
                  <td key={id} className="px-1 py-1 text-right">{fmt(project.variants![id]!.metrics[k]?.value ?? 0, k === 'heat' ? 2 : 0)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <H>Концепция: {VARIANTS[variant].title}</H>
      <p className="text-xs text-[var(--ink-1)]">{project.variants?.[variant]?.concept}</p>
      <H>Показатели варианта</H>
      {project.variants?.[variant] && (
        <Metrics v={project.variants[variant]!} keys={['residents', 'flats', 'resGfa', 'nonResGfa', 'siteHa', 'density', 'greenPerResident', 'schoolPlaces', 'kindergartenPlaces', 'parkingNeed', 'parkingProvided']} />
      )}
    </div>
  )
}

// --- Estimate -----------------------------------------------------------------------------------

const GROUP_LABEL: Record<EstimateLine['group'], string> = {
  buildings: 'Здания', roads: 'Дороги', parking: 'Парковки', water: 'Водоснабжение', hot: 'Горячее водоснабжение', heat: 'Отопление',
  power: 'Электроснабжение', sewer: 'Канализация', green: 'Озеленение', design: 'Проектирование', logistics: 'Логистика', materials: 'Основные материалы (справочно)',
}

export function EstimatePanel({ project, variant, busy, onRates }: { project: Project; variant: Variant; busy: boolean; onRates: (r: Record<string, number>) => void }) {
  const [draft, setDraft] = useState<Record<string, string>>({})
  useEffect(() => setDraft({}), [project.id, project.updatedAt])
  const e = variant.estimate
  const groups = [...new Set(e.lines.map((l) => l.group))]
  const counts = { confirmed: 0, calculated: 0, assumption: 0 }
  for (const l of e.lines) if (l.total) counts[l.trust] += l.total
  const edited = Object.keys(draft).length > 0

  const csv = () => {
    const rows = [['Раздел', 'Позиция', 'Кол-во', 'Ед.', 'Ставка, ₸', 'Сумма, ₸', 'Статус', 'Основание', 'Источник']]
    for (const l of e.lines) rows.push([GROUP_LABEL[l.group], l.label, String(l.qty), l.unit, String(l.rate), String(l.total), TRUST[l.trust].label + (l.rfq ? ', нужно КП' : ''), l.basis, l.source?.url ?? ''])
    rows.push(['', `Непредвиденные ${e.contingencyPct} %`, '', '', '', String(Math.round(e.total - e.total / (1 + e.contingencyPct / 100))), '', '', ''])
    rows.push(['', 'ИТОГО', '', '', '', String(e.total), '', '', ''])
    const text = '﻿' + rows.map((r) => r.map((c) => `"${c.replace(/"/g, '""')}"`).join(';')).join('\n')
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
    a.download = `smeta-${variant.id}-${project.id.slice(0, 8)}.csv`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  return (
    <div>
      <div className="flex items-baseline justify-between">
        <H>Предварительная смета · {variant.title}</H>
        <button className="chip chip--sm" onClick={csv} title="Скачать смету в CSV (Excel)">CSV</button>
      </div>
      <div className="text-2xl font-semibold text-[var(--ink-1)]">{kzt(e.total)}</div>
      <div className="text-xs text-[var(--ink-2)]">
        {kzt(e.perResidentKzt)} на жителя · {fmt(e.perM2Kzt)} ₸ на м² жилья · включая {e.contingencyPct} % непредвиденных
      </div>
      <div className="mt-2 flex h-2 overflow-hidden rounded" aria-label="Доля суммы по статусу достоверности">
        {(['confirmed', 'calculated', 'assumption'] as Trust[]).map((t) => (
          <div key={t} style={{ width: `${(counts[t] / Math.max(1, counts.confirmed + counts.calculated + counts.assumption)) * 100}%`, background: TRUST[t].color }} title={`${TRUST[t].label}: ${kzt(counts[t])}`} />
        ))}
      </div>
      <div className="mt-1 flex flex-wrap gap-2 text-[10px] text-[var(--ink-2)]">
        {(['confirmed', 'calculated', 'assumption'] as Trust[]).map((t) => (
          <span key={t}><TrustBadge trust={t} /> {kzt(counts[t])}</span>
        ))}
      </div>
      {project.research?.status !== 'done' && (
        <p className="mt-2 rounded-md border border-[#d28e05] p-2 text-xs text-[var(--ink-1)]">
          ≈ Ставки — рабочие допущения порядка величины без подтверждённого источника. По каждой позиции нужен запрос коммерческого предложения (КП) или расчёт по сметным нормативам РК. Ставку можно заменить своей — смета пересчитается на сервере.
        </p>
      )}

      {groups.map((g) => (
        <section key={g}>
          <H>{GROUP_LABEL[g]}</H>
          {e.lines.filter((l) => l.group === g).map((l) => (
            <div key={l.key} className="border-b border-[var(--line)] py-1.5 text-xs last:border-0">
              <div className="flex items-start justify-between gap-2">
                <span className="text-[var(--ink-1)]">{l.label}</span>
                <span className="whitespace-nowrap font-semibold text-[var(--ink-1)]">{l.total ? kzt(l.total) : '—'}</span>
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[var(--ink-2)]">
                <span>{fmt(l.qty, l.qty % 1 ? 1 : 0)} {l.unit} ×</span>
                {l.unit.startsWith('%') ? (
                  <span>от СМР</span>
                ) : (
                  <input
                    type="number"
                    min={1}
                    aria-label={`Ставка: ${l.label}, тенге за ${l.unit}`}
                    className="w-24 rounded border border-[var(--ring)] bg-transparent px-1 text-right text-[var(--ink-1)] outline-none focus:border-[var(--accent)]"
                    value={draft[l.key] ?? String(l.rate)}
                    onChange={(ev) => setDraft((d) => ({ ...d, [l.key]: ev.target.value }))}
                  />
                )}
                {!l.unit.startsWith('%') && <span>₸/{l.unit}</span>}
                <TrustBadge trust={l.trust} />
                {l.rfq && <span className="rounded bg-[var(--hover)] px-1 text-[10px]" title="Цена не подтверждена: требуется коммерческое предложение">нужно КП</span>}
              </div>
              <div className="mt-0.5 text-[10px] text-[var(--ink-2)]">
                {l.basis}
                {l.source?.url && (
                  <>
                    {' '}
                    <a className="text-[var(--accent)] underline" href={l.source.url} target="_blank" rel="noreferrer noopener">источник</a>
                    {l.source.accessed && ` (${l.source.accessed})`}
                  </>
                )}
              </div>
            </div>
          ))}
        </section>
      ))}
      <div className="sticky bottom-0 mt-2 flex gap-1 bg-[var(--surface)] py-2">
        <button
          className="chip chip--on flex-1"
          disabled={!edited || busy}
          onClick={() => {
            const next = { ...(project.rateOverrides ?? {}) }
            for (const [k, v] of Object.entries(draft)) {
              const n = Number(v)
              if (n > 0) next[k] = n
            }
            onRates(next)
          }}
        >
          {busy ? 'Пересчёт…' : 'Пересчитать со своими ставками'}
        </button>
        {project.rateOverrides && Object.keys(project.rateOverrides).length > 0 && (
          <button className="chip" disabled={busy} onClick={() => onRates({})} title="Вернуть ставки из источников и допущений модели">
            Сбросить
          </button>
        )}
      </div>
    </div>
  )
}

// --- Engineering & transport --------------------------------------------------------------------

export function EngineeringPanel({ project, variant }: { project: Project; variant: Variant }) {
  const site = project.site!
  return (
    <div>
      <H>Нагрузки · {variant.title}</H>
      <Metrics v={variant} keys={['water', 'hot', 'sewer', 'power', 'transformers', 'heat', 'heatSource']} />
      <H>Сети в проекте</H>
      <Legend kinds={['net_water', 'net_hot', 'net_heat', 'net_power', 'net_sewer']} />
      <Metrics v={variant} keys={['waterKm', 'hotKm', 'heatKm', 'powerKm', 'sewerKm']} />
      <H>Источники подключения</H>
      <ul className="space-y-1 text-xs text-[var(--ink-1)]">
        {site.substation && <li>⚡ {site.substation.name ?? 'Подстанция'}{site.substation.kv ? ` ${site.substation.kv} кВ` : ''} — {fmt(site.substation.distanceM)} м <TrustBadge trust="confirmed" /></li>}
        {site.chp && <li>♨ {site.chp.name} — {fmt(site.chp.distanceM / 1000, 1)} км <TrustBadge trust="confirmed" /></li>}
        {site.nearestRoad && <li>🛣 Ближайшая улица ({site.nearestRoad.kind}{site.nearestRoad.name ? `, ${site.nearestRoad.name}` : ''}) — {fmt(site.nearestRoad.distanceM)} м: принята трасса водопровода и канализации <TrustBadge trust="assumption" /></li>}
      </ul>
      <p className="mt-2 text-[10px] text-[var(--ink-2)]">
        Положение объектов — из OpenStreetMap. Свободные мощности, давления и диаметры существующих сетей в открытых данных отсутствуют: для проекта нужны технические условия от энергоснабжающей, водоканала и теплоснабжающей организаций Кызылорды.
      </p>
    </div>
  )
}

export function TransportPanel({ project, variant }: { project: Project; variant: Variant }) {
  const site = project.site!
  const load = variant.metrics.gateLoad?.value ?? 0
  return (
    <div>
      <H>Транспортная нагрузка · {variant.title}</H>
      <Metrics v={variant} keys={['tripsDay', 'carsPeak', 'gateLoad', 'ptPeak', 'buses', 'roadKm', 'parkingNeed', 'parkingProvided']} />
      <p className="mt-1 text-xs" style={{ color: load >= 85 ? 'var(--bad-ink)' : 'var(--ink-2)' }}>
        {load >= 100 ? '▲ Выезд перегружен в час пик: нужен второй выезд или расширение примыкания.' : load >= 85 ? '▲ Выезд близок к пределу пропускной способности.' : '● Выезд справляется с часом пик.'}
      </p>
      <H>Общественный транспорт рядом</H>
      {site.busStops.length ? (
        <ul className="space-y-0.5 text-xs text-[var(--ink-1)]">
          {site.busStops.slice(0, 5).map((s, i) => (
            <li key={i}>🚌 {s.name ?? 'Остановка'} — {fmt(s.distanceM)} м</li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-[var(--ink-2)]">Нет данных об остановках: в локальном снимке OSM их нет, а Overpass API был недоступен при расчёте.</p>
      )}
      <Legend kinds={['bus_route']} />
    </div>
  )
}

export function Legend({ kinds }: { kinds: (keyof typeof NET_LABEL)[] }) {
  return (
    <div className="my-1 flex flex-wrap gap-2 text-[11px] text-[var(--ink-2)]">
      {kinds.map((k) => (
        <span key={k} className="inline-flex items-center gap-1">
          <span className="inline-block h-1 w-4 rounded" style={{ background: `rgb(${KIND_COLOR[k].slice(0, 3).join(',')})` }} />
          {NET_LABEL[k]}
        </span>
      ))}
    </div>
  )
}

// --- Sources, companies, site -------------------------------------------------------------------

const ROLE: Record<Company['role'], string> = { developer: 'Застройщик', contractor: 'Подрядчик', supplier: 'Поставщик', design: 'Проектирование', utility: 'Коммунальная служба' }

export function SourcesPanel({ project }: { project: Project }) {
  const site = project.site!
  const r = project.research
  return (
    <div>
      <H>Территория</H>
      <ul className="space-y-0.5 text-xs text-[var(--ink-1)]">
        <li>Участок: {site.center[1].toFixed(5)}, {site.center[0].toFixed(5)} ({site.bank === 'L' ? 'левый берег' : site.bank === 'R' ? 'правый берег' : 'вне зон'}){site.movedM > 0 && `, в ${fmt(site.movedM)} м от запрошенной точки`}</li>
        <li>До Сырдарьи {fmt(site.riverM)} м · зданий в радиусе 500 м: {site.buildingsWithin500}</li>
        <li>Школ в 2 км: {site.schools.length}{site.schools[0] && ` (ближайшая ${fmt(site.schools[0].distanceM)} м)`} · детсадов: {site.kindergartens.length} · поликлиник в 3 км: {site.clinics.length} · магазинов в 1,5 км: {site.shops.length}</li>
      </ul>
      {site.gaps.length > 0 && (
        <>
          <H>Ограничения данных</H>
          <ul className="list-disc space-y-0.5 pl-4 text-xs text-[var(--ink-2)]">
            {site.gaps.map((g, i) => <li key={i}>{g}</li>)}
          </ul>
        </>
      )}
      {project.brief?.notes.length ? (
        <>
          <H>Замечания к запросу</H>
          <ul className="list-disc space-y-0.5 pl-4 text-xs text-[var(--ink-2)]">
            {project.brief.notes.map((g, i) => <li key={i}>{g}</li>)}
          </ul>
        </>
      ) : null}

      <H>Компании и поставщики Казахстана</H>
      {r?.status === 'done' ? (
        r.companies.length ? (
          <ul className="space-y-1.5 text-xs">
            {r.companies.map((c, i) => (
              <li key={i} className="border-b border-[var(--line)] pb-1 last:border-0">
                <div className="flex items-center justify-between gap-2 text-[var(--ink-1)]">
                  <b>{c.name}</b>
                  <span className="text-[10px] text-[var(--ink-2)]">{ROLE[c.role]}</span>
                </div>
                <div className="text-[var(--ink-2)]">{c.services}{c.city && ` · ${c.city}`}</div>
                <div className="text-[10px]">
                  {c.website && <a className="mr-2 text-[var(--accent)] underline" href={c.website} target="_blank" rel="noreferrer noopener">сайт</a>}
                  <a className="text-[var(--accent)] underline" href={c.source.url} target="_blank" rel="noreferrer noopener">источник: {c.source.title}</a>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-[var(--ink-2)]">Поиск не нашёл компаний с подтверждённым источником.</p>
        )
      ) : (
        <p className="rounded-md border border-[var(--ring)] p-2 text-xs text-[var(--ink-2)]">
          {r?.message ?? 'Поиск не выполнялся.'} Список компаний не заполняется без проверенного источника — названия, цены и наличие материалов не выдумываются.
        </p>
      )}
      {r?.status === 'done' && (
        <p className="mt-1 text-[10px] text-[var(--ink-2)]">
          Веб-поиск Claude: просмотрено ссылок {r.searched}, найдено цен с источником {r.rates.length}; отброшено записей без ссылки из результатов поиска: {r.dropped}. Цены и компании нужно перепроверить перед закупкой.
        </p>
      )}

      <H>Источники данных</H>
      <ul className="space-y-0.5 text-xs">
        {site.sources.map((s, i) => (
          <li key={i} className="text-[var(--ink-2)]">
            {s.url ? <a className="text-[var(--accent)] underline" href={s.url} target="_blank" rel="noreferrer noopener">{s.title}</a> : s.title}
            {s.accessed && ` · ${s.accessed}`}
            {s.note && ` · ${s.note}`}
          </li>
        ))}
        {r?.rates.map((x) => (
          <li key={x.key} className="text-[var(--ink-2)]">
            Цена «{x.key}»: <a className="text-[var(--accent)] underline" href={x.source.url} target="_blank" rel="noreferrer noopener">{x.source.title}</a> · {x.source.accessed}
          </li>
        ))}
        <li className="text-[var(--ink-2)]">Нормы и удельные показатели — см. пометки у каждой цифры (наведите курсор).</li>
      </ul>
    </div>
  )
}

/** Card of the object clicked on the map. */
export function FeatureCard({ f, onClose }: { f: PlanFeature; onClose: () => void }) {
  const p = f.properties
  const rows: [string, string | undefined][] = [
    ['Этажей', p.floors?.toString()],
    ['Высота', p.height ? `${fmt(p.height, 1)} м` : undefined],
    ['Общая площадь', p.gfa ? `${fmt(p.gfa)} м²` : undefined],
    ['Квартир', p.flats?.toString()],
    ['Жителей', p.residents?.toString()],
    ['Мест', p.places?.toString()],
    ['Полос', p.lanes?.toString()],
    ['Ширина проезжей части', p.widthM ? `${p.widthM} м` : undefined],
    ['Длина', p.lengthM ? `${fmt(p.lengthM)} м` : undefined],
    ['Площадь', p.areaM2 ? `${fmt(p.areaM2)} м²` : undefined],
    ['Первый этаж', p.retailGround ? 'коммерческие помещения' : undefined],
  ]
  return (
    <div className="panel p-3">
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-sm font-semibold text-[var(--ink-1)]">{p.name}</h3>
        <button className="chip chip--sm" onClick={onClose} aria-label="Закрыть">✕</button>
      </div>
      <div className="mt-1">
        {rows.filter(([, v]) => v).map(([k, v]) => (
          <div key={k} className="flex justify-between border-b border-[var(--line)] py-0.5 text-xs last:border-0">
            <span className="text-[var(--ink-2)]">{k}</span>
            <span className="text-[var(--ink-1)]">{v}</span>
          </div>
        ))}
      </div>
      {p.connection && <div className="mt-1"><TrustBadge trust="assumption" /> <span className="text-[10px] text-[var(--ink-2)]">подключение к существующей сети</span></div>}
      {p.note && <p className="mt-1 text-[10px] text-[var(--ink-2)]">{p.note}</p>}
    </div>
  )
}

// --- Site suitability -------------------------------------------------------------------------

const LEVEL: Record<TerrainCheck['level'], { icon: string; color: string; label: string }> = {
  ok: { icon: '●', color: 'var(--good-ink)', label: 'нет ограничений' },
  warn: { icon: '▲', color: '#d28e05', label: 'требует внимания' },
  bad: { icon: '■', color: 'var(--bad-ink)', label: 'ограничение' },
  unknown: { icon: '?', color: 'var(--ink-2)', label: 'нет данных' },
}
const VERDICT: Record<Suitability['verdict'], { title: string; color: string }> = {
  suitable: { title: 'Участок пригоден', color: 'var(--good-ink)' },
  caution: { title: 'Пригоден с оговорками', color: '#d28e05' },
  unsuitable: { title: 'Есть ограничения', color: 'var(--bad-ink)' },
}

export function TerrainPanel({ project, waterHistory, onWaterHistory }: { project: Project; waterHistory: boolean; onWaterHistory: (v: boolean) => void }) {
  const t = project.terrain
  if (!t) return <p className="text-xs text-[var(--ink-2)]">Проверка территории появилась после создания этого проекта. Создайте проект заново, чтобы увидеть рельеф, затопления и грунт.</p>
  const v = VERDICT[t.verdict]
  return (
    <div>
      <div className="rounded-md border p-2" style={{ borderColor: v.color }}>
        <div className="text-sm font-semibold" style={{ color: v.color }}>{v.title}</div>
        <p className="mt-0.5 text-xs text-[var(--ink-1)]">{t.summary}</p>
        {t.siteFiltered && <p className="mt-1 text-[10px] text-[var(--ink-2)]">Участок выбран так, чтобы обойти места, где стояла вода, низины у реки и водоохранную зону.</p>}
      </div>
      <label className="mt-2 flex items-center gap-2 text-xs text-[var(--ink-1)]">
        <input type="checkbox" checked={waterHistory} onChange={(e) => onWaterHistory(e.target.checked)} />
        Показать на карте, где стояла вода в 1984–2021 гг.
      </label>

      {t.elevation && Number.isFinite(t.elevation.aboveRiver) && (
        <div className="mt-2 grid grid-cols-3 gap-1 text-center">
          {[
            [`${fmt(t.elevation.aboveRiver, 1)} м`, 'над рекой'],
            [`${fmt(t.elevation.min, 1)}–${fmt(t.elevation.max, 1)} м`, 'отметки'],
            [`${fmt(t.elevation.maxSlopePct, 1)} %`, 'уклон'],
          ].map(([a, b]) => (
            <div key={b} className="rounded-md bg-[var(--hover)] p-1.5">
              <div className="text-sm font-semibold text-[var(--ink-1)]">{a}</div>
              <div className="text-[10px] text-[var(--ink-2)]">{b}</div>
            </div>
          ))}
        </div>
      )}

      <H>Проверки</H>
      {t.checks.map((c) => (
        <div key={c.id} className="border-b border-[var(--line)] py-1.5 text-xs last:border-0">
          <div className="flex items-start justify-between gap-2">
            <span className="flex items-start gap-1.5 text-[var(--ink-1)]">
              <span style={{ color: LEVEL[c.level].color }} title={LEVEL[c.level].label} aria-label={LEVEL[c.level].label}>{LEVEL[c.level].icon}</span>
              {c.label}
            </span>
            <TrustBadge trust={c.trust} />
          </div>
          <div className="ml-4 text-[var(--ink-1)]">{c.value}</div>
          <div className="ml-4 text-[10px] text-[var(--ink-2)]">{c.basis}</div>
        </div>
      ))}

      {t.soil && t.soil.clayPct !== undefined && (
        <>
          <H>Состав грунта, {t.soil.depth}</H>
          <div className="flex h-3 overflow-hidden rounded" aria-label="Глина, пыль, песок">
            {([['глина', t.soil.clayPct, '#a0522d'], ['пыль', t.soil.siltPct, '#c8a165'], ['песок', t.soil.sandPct, '#e8d29a']] as const).map(([n, v, c]) => (
              <div key={n} style={{ width: `${v ?? 0}%`, background: c }} title={`${n} ${fmt(v ?? 0, 1)} %`} />
            ))}
          </div>
          <div className="mt-0.5 flex gap-3 text-[10px] text-[var(--ink-2)]">
            <span>глина {fmt(t.soil.clayPct, 0)} %</span><span>пыль {fmt(t.soil.siltPct ?? 0, 0)} %</span><span>песок {fmt(t.soil.sandPct ?? 0, 0)} %</span>
          </div>
        </>
      )}

      <H>Что заказать до проектирования</H>
      <ul className="list-disc space-y-0.5 pl-4 text-xs text-[var(--ink-1)]">
        {t.surveys.map((s, i) => <li key={i}>{s}</li>)}
      </ul>

      <H>Источники</H>
      <ul className="space-y-0.5 text-[10px] text-[var(--ink-2)]">
        {t.sources.map((s, i) => (
          <li key={i}>
            {s.url ? <a className="text-[var(--accent)] underline" href={s.url} target="_blank" rel="noreferrer noopener">{s.title}</a> : s.title}
            {s.accessed && ` · ${s.accessed}`}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[10px] text-[var(--ink-2)]">Открытые данные дают предварительную картину. Грунтовые воды, несущая способность и засолённость на глубине известны только по изысканиям.</p>
    </div>
  )
}
