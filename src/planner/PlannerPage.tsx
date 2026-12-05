// AI City Planner page (#/planner): request → server job → three district variants on a 3D map,
// with comparison, estimate in KZT, engineering, transport and sources. Projects are kept on the server.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { tone, type Theme } from '../config'
import { plannerApi, type PlannerStatus } from './api'
import { VARIANTS } from './norms'
import { LAYER_LABEL, PlannerMap, type PlanLayer } from './PlannerMap'
import { ComparePanel, EngineeringPanel, EstimatePanel, FeatureCard, H, SourcesPanel, TerrainPanel, TransportPanel, kzt } from './panels'
import type { LngLat, PlanFeature, Project, ProjectSummary, VariantId } from './types'
import { VARIANT_IDS } from './types'

const EXAMPLE =
  'Спроектируй новый жилой микрорайон на левом берегу Кызылорды для 1000 жителей. Создай жилые дома, дороги, парковки, горячее и холодное водоснабжение, отопление, электричество, канализацию, магазины, зелёные зоны и общественный транспорт. Предложи три варианта застройки с разными бюджетами.'
const EXAMPLES = [
  'Жилой квартал на 3000 жителей на правом берегу со школой и парком',
  'Сол жағалауда 500 пәтерлік тұрғын үй ауданы',
]

type Tab = 'compare' | 'site' | 'estimate' | 'engineering' | 'transport' | 'sources'
const TABS: [Tab, string][] = [
  ['compare', 'Варианты'],
  ['site', 'Участок'],
  ['estimate', 'Смета'],
  ['engineering', 'Инженерия'],
  ['transport', 'Транспорт'],
  ['sources', 'Источники'],
]

const projectFromHash = () => /^#\/planner\/([a-f0-9-]{36})/.exec(location.hash)?.[1]

export default function PlannerPage() {
  const [theme, setTheme] = useState<Theme>('dark')
  const [status, setStatus] = useState<PlannerStatus | null>(null)
  const [serverError, setServerError] = useState<string>()
  const [projects, setProjects] = useState<ProjectSummary[]>([])
  const [project, setProject] = useState<Project | null>(null)
  const [openId, setOpenId] = useState<string | undefined>(projectFromHash)
  const [prompt, setPrompt] = useState(EXAMPLE)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string>()
  const [variant, setVariant] = useState<VariantId>('standard')
  const [view3d, setView3d] = useState(true)
  const [layers, setLayers] = useState<Record<PlanLayer, boolean>>({ buildings: true, land: true, roads: true, transport: true, networks: false })
  const [tab, setTab] = useState<Tab>('compare')
  const [waterHistory, setWaterHistory] = useState(false)
  const [picked, setPicked] = useState<PlanFeature | null>(null)
  const [focus, setFocus] = useState<{ center: LngLat; key: number }>()
  const [mobilePane, setMobilePane] = useState<'request' | 'result'>(() => (projectFromHash() ? 'result' : 'request'))
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    document.documentElement.dataset.theme = tone(theme)
  }, [theme])

  const refreshList = useCallback(() => plannerApi.list().then(setProjects, (e: Error) => setServerError(e.message)), [])
  useEffect(() => {
    plannerApi.status().then(setStatus, (e: Error) => setServerError(e.message))
    refreshList()
  }, [refreshList])

  // The open project lives in the URL, so a link or a reload returns to it.
  useEffect(() => {
    const onHash = () => setOpenId(projectFromHash())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])
  const open = (id: string | undefined) => {
    location.hash = id ? `#/planner/${id}` : '#/planner'
  }

  useEffect(() => {
    if (!openId) return setProject(null)
    let live = true
    let timer = 0
    const poll = () =>
      plannerApi.get(openId).then(
        (p) => {
          if (!live) return
          setProject(p)
          if (p.status === 'queued' || p.status === 'running') timer = window.setTimeout(poll, 1500)
          else refreshList()
        },
        (e: Error) => live && setError(e.message),
      )
    poll()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [openId, refreshList])

  // Fly to the plot when it is known.
  const center = project?.site?.center
  useEffect(() => {
    if (center) setFocus({ center, key: Date.now() })
  }, [center?.[0], center?.[1], project?.id])
  useEffect(() => {
    setPicked(null)
    if (project?.variants && !project.variants[variant]) setVariant(VARIANT_IDS.find((v) => project.variants![v]) ?? 'standard')
  }, [project?.id, project?.status])

  const current = project?.variants?.[variant]
  const features = useMemo(() => current?.features ?? [], [current])

  async function submit() {
    if (sending || prompt.trim().length < 10) return
    setSending(true)
    setError(undefined)
    try {
      const p = await plannerApi.create(prompt.trim())
      setProject(p)
      open(p.id)
      refreshList()
      setMobilePane('result')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setSending(false)
    }
  }

  async function setRates(r: Record<string, number>) {
    if (!project) return
    setSaving(true)
    try {
      setProject(await plannerApi.setRates(project.id, r))
      refreshList()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  const working = project && (project.status === 'queued' || project.status === 'running')

  return (
    <div className="relative h-full w-full overflow-hidden">
      <PlannerMap features={features} variant={variant} theme={theme} view3d={view3d} layers={layers} waterHistory={waterHistory} focus={focus} selectedId={picked?.id} onPick={setPicked} />

      {/* Top bar: navigation, variant switch, 2D/3D, layers */}
      <header className="pointer-events-none absolute inset-x-0 top-0 flex flex-wrap items-start gap-2 p-3">
        <div className="panel pointer-events-auto flex items-center gap-3 px-3 py-2">
          <a href="#/" className="chip chip--sm" title="Вернуться к цифровому двойнику">← Двойник</a>
          <div>
            <div className="text-[10px] uppercase tracking-wide text-[var(--ink-2)]">Digital Twin Кызылорда</div>
            <h1 className="text-base font-semibold leading-tight text-[var(--ink-1)]">AI City Planner</h1>
          </div>
          {status && !status.ai && (
            <span className="text-[11px] text-[var(--ink-2)]" title="Ключ модели не задан на сервере: запрос разбирается правилами">
              ▲ без AI-модели
            </span>
          )}
        </div>
        {project?.variants && (
          <div className="panel pointer-events-auto flex flex-wrap items-center gap-1 p-1.5" role="radiogroup" aria-label="Вариант застройки">
            {VARIANT_IDS.filter((v) => project.variants![v]).map((v) => (
              <button key={v} role="radio" aria-checked={variant === v} className={`chip ${variant === v ? 'chip--on' : ''}`} onClick={() => { setVariant(v); setPicked(null) }}>
                {VARIANTS[v].title}
                <span className="ml-1 text-[10px] opacity-80">{kzt(project.variants![v]!.estimate.total)}</span>
              </button>
            ))}
          </div>
        )}
        <div className="panel pointer-events-auto flex flex-wrap items-center gap-1 p-1.5">
          <div className="flex gap-1" role="radiogroup" aria-label="Режим карты">
            {([[false, '2D'], [true, '3D']] as const).map(([v, l]) => (
              <button key={l} role="radio" aria-checked={view3d === v} className={`chip chip--sm ${view3d === v ? 'chip--on' : ''}`} onClick={() => setView3d(v)}>{l}</button>
            ))}
          </div>
          <span className="mx-1 h-4 w-px bg-[var(--line)]" />
          {(Object.keys(LAYER_LABEL) as PlanLayer[]).map((l) => (
            <button key={l} aria-pressed={layers[l]} className={`chip chip--sm ${layers[l] ? 'chip--on' : ''}`} onClick={() => setLayers((s) => ({ ...s, [l]: !s[l] }))}>
              {LAYER_LABEL[l]}
            </button>
          ))}
          <button
            aria-pressed={waterHistory}
            className={`chip chip--sm ${waterHistory ? 'chip--on' : ''}`}
            title="Где стояла вода в 1984–2021 гг. по спутникам (JRC Global Surface Water): разливы реки, рисовые чеки, каналы"
            onClick={() => setWaterHistory(!waterHistory)}
          >
            История воды
          </button>
          <span className="mx-1 h-4 w-px bg-[var(--line)]" />
          <button className="chip chip--sm" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} title="Тема карты">
            {theme === 'dark' ? '☀' : '☾'}
          </button>
        </div>
      </header>

      {/* Mobile: one pane at a time */}
      <div className="panel absolute inset-x-2 bottom-2 z-10 grid grid-cols-2 gap-1 p-1 md:hidden" role="tablist">
        <button role="tab" aria-selected={mobilePane === 'request'} className={`chip ${mobilePane === 'request' ? 'chip--on' : ''}`} onClick={() => setMobilePane('request')}>Запрос и проекты</button>
        <button role="tab" aria-selected={mobilePane === 'result'} className={`chip ${mobilePane === 'result' ? 'chip--on' : ''}`} onClick={() => setMobilePane('result')}>Результат</button>
      </div>

      {/* Left: request, progress, projects */}
      <aside
        className={`panel absolute z-10 flex flex-col gap-2 overflow-y-auto p-4 max-md:inset-x-2 max-md:bottom-14 max-md:max-h-[50vh] md:left-3 md:top-36 md:max-h-[calc(100vh-11rem)] md:w-80 ${mobilePane === 'request' ? '' : 'max-md:hidden'}`}
        aria-label="Запрос к AI City Planner"
      >
        {serverError && <p className="rounded-md border border-[var(--bad-ink)] p-2 text-xs text-[var(--bad-ink)]">{serverError}</p>}
        <H>Задача для AI</H>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <textarea
            value={prompt}
            rows={6}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit()
            }}
            aria-label="Опишите район, который нужно спроектировать"
            className="w-full resize-y rounded-md border border-[var(--ring)] bg-transparent px-2 py-1 text-sm text-[var(--ink-1)] outline-none focus:border-[var(--accent)]"
          />
          <div className="mt-1 flex flex-wrap gap-1">
            {EXAMPLES.map((e) => (
              <button key={e} type="button" className="chip chip--sm text-left" onClick={() => setPrompt(e)}>{e}</button>
            ))}
          </div>
          <button type="submit" className="chip chip--on mt-2 w-full" disabled={sending || prompt.trim().length < 10 || Boolean(serverError)}>
            {sending ? 'Отправка…' : '✦ Спроектировать три варианта'}
          </button>
        </form>
        {status && !status.ai && (
          <p className="text-[11px] text-[var(--ink-2)]">
            ▲ Ключ модели на сервере не задан (ALEM_API_KEY или ANTHROPIC_API_KEY в .env.local). Планировка, инженерия и смета считаются, запрос разбирается правилами.
          </p>
        )}
        {status?.ai && !status.research && (
          <p className="text-[11px] text-[var(--ink-2)]">
            ▲ Поиск реальных цен и компаний недоступен: у подключённой модели нет веб-поиска, а без проверяемых ссылок они не подставляются. Нужен ANTHROPIC_API_KEY (Claude с веб-поиском).
          </p>
        )}
        {error && <p className="text-xs text-[var(--bad-ink)]">{error}</p>}

        {project && (
          <section>
            <H>Ход расчёта</H>
            <p className="mb-1 text-xs text-[var(--ink-1)]">{project.title}</p>
            <ol className="space-y-1 text-xs" aria-live="polite">
              {project.stages.map((s) => (
                <li key={s.id} className="flex gap-1.5">
                  <span aria-hidden className={s.status === 'failed' ? 'text-[var(--bad-ink)]' : s.status === 'done' ? 'text-[var(--good-ink)]' : 'text-[var(--ink-2)]'}>
                    {s.status === 'done' ? '✓' : s.status === 'running' ? '◌' : s.status === 'failed' ? '✕' : s.status === 'skipped' ? '–' : '·'}
                  </span>
                  <span>
                    <span className={s.status === 'running' ? 'font-semibold text-[var(--ink-1)]' : 'text-[var(--ink-1)]'}>{s.label}</span>
                    {s.note && <span className="block text-[10px] text-[var(--ink-2)]">{s.note}</span>}
                  </span>
                </li>
              ))}
            </ol>
            {project.status === 'failed' && <p className="mt-1 text-xs text-[var(--bad-ink)]">{project.error}</p>}
          </section>
        )}

        <section>
          <H>Проекты</H>
          {!projects.length && <p className="text-xs text-[var(--ink-2)]">Пока нет сохранённых проектов.</p>}
          <ul className="space-y-1">
            {projects.map((p) => (
              <li key={p.id} className={`flex items-start gap-1 rounded-md border px-2 py-1 text-xs ${p.id === project?.id ? 'border-[var(--accent)]' : 'border-[var(--ring)]'}`}>
                <button className="flex-1 text-left text-[var(--ink-1)]" onClick={() => { open(p.id); setMobilePane('result') }}>
                  <span className="line-clamp-2">{p.title}</span>
                  <span className="block text-[10px] text-[var(--ink-2)]">
                    {new Date(p.createdAt).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' })}
                    {p.status !== 'done' && ` · ${p.status === 'failed' ? 'ошибка' : 'считается…'}`}
                    {p.totals?.economy && ` · от ${kzt(Math.min(...Object.values(p.totals) as number[]))}`}
                  </span>
                </button>
                <button
                  className="chip chip--sm"
                  aria-label="Удалить проект"
                  title="Удалить проект"
                  onClick={async () => {
                    if (!confirm('Удалить проект безвозвратно?')) return
                    await plannerApi.remove(p.id).catch((e: Error) => setError(e.message))
                    if (p.id === project?.id) open(undefined)
                    refreshList()
                  }}
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        </section>
      </aside>

      {/* Right: results */}
      {project && (
        <aside
          className={`absolute z-10 flex flex-col gap-2 max-md:inset-x-2 max-md:bottom-14 max-md:max-h-[50vh] md:right-3 md:top-36 md:max-h-[calc(100vh-11rem)] md:w-[26rem] ${mobilePane === 'result' ? '' : 'max-md:hidden'}`}
          aria-label="Результаты проектирования"
        >
          {picked && <FeatureCard f={picked} onClose={() => setPicked(null)} />}
          <div className="panel flex min-h-0 flex-col">
            <div className="grid grid-cols-6 gap-1 border-b border-[var(--line)] p-1.5" role="tablist">
              {TABS.map(([t, l]) => (
                <button key={t} role="tab" aria-selected={tab === t} className={`chip chip--sm ${tab === t ? 'chip--on' : ''}`} onClick={() => setTab(t)} disabled={!current && t !== 'compare'}>
                  {l}
                </button>
              ))}
            </div>
            <div className="min-h-0 overflow-y-auto p-4">
              {working && !current ? (
                <p className="text-sm text-[var(--ink-2)]">Идёт расчёт… Этапы — в левой панели. Можно закрыть страницу: проект сохраняется на сервере.</p>
              ) : project.status === 'failed' && !current ? (
                <p className="text-sm text-[var(--bad-ink)]">{project.error}</p>
              ) : current ? (
                tab === 'compare' ? <ComparePanel project={project} variant={variant} onVariant={setVariant} />
                : tab === 'site' ? <TerrainPanel project={project} waterHistory={waterHistory} onWaterHistory={setWaterHistory} />
                : tab === 'estimate' ? <EstimatePanel project={project} variant={current} busy={saving || Boolean(working)} onRates={setRates} />
                : tab === 'engineering' ? <EngineeringPanel project={project} variant={current} />
                : tab === 'transport' ? <TransportPanel project={project} variant={current} />
                : <SourcesPanel project={project} />
              ) : null}
              {working && current && <p className="mt-2 text-[11px] text-[var(--ink-2)]">◌ Продолжается: {project.stages.find((s) => s.status === 'running')?.label}</p>}
            </div>
          </div>
        </aside>
      )}
    </div>
  )
}
