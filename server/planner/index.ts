// AI City Planner API, mounted on the project's existing server (the Vite dev/preview server, next to
// the /api/anthropic proxy). Projects are JSON files in data/planner/projects; generation runs as a
// background job that saves its progress after every stage, and the page polls the project.
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Connect, Plugin } from 'vite'
import { loadEnv } from 'vite'
import { buildVariant, footprintM, needsOf } from '../../src/planner/plan'
import { VARIANT_IDS, type Project, type ProjectSummary, type Stage, type StageId } from '../../src/planner/types'
import { MODEL, aiClient, briefFromClaude, briefFromQwen, briefFromRules, research, reviewWithQwen } from './ai'
import { alemConfig, type AlemConfig } from '../alem'
import { pickSite, siteContext } from './geo'

const STAGES: [StageId, string][] = [
  ['brief', 'Анализ запроса'],
  ['site', 'Выбор территории по данным OSM'],
  ['context', 'Существующая инфраструктура вокруг'],
  ['needs', 'Расчёт потребностей района'],
  ['layout', 'Три варианта планировки и 3D-модели'],
  ['networks', 'Инженерные сети и транспорт'],
  ['research', 'Поиск цен, компаний и поставщиков'],
  ['estimate', 'Смета в тенге'],
  ['review', 'AI-заключение по вариантам'],
]

export function plannerApi(): Plugin {
  let root = process.cwd()
  let key = ''
  let alem: AlemConfig = { key: '', baseUrl: '', model: '' }
  const dir = () => path.join(root, 'data/planner/projects')
  const file = (id: string) => path.join(dir(), `${id}.json`)
  const valid = (id: string) => /^[a-f0-9-]{36}$/.test(id)

  // Projects are served from memory; the files are their persistent copy. Writes to one file are
  // chained, and a rename blocked by a reader (Windows) is retried.
  const cache = new Map<string, Project>()
  const writing = new Map<string, Promise<void>>()
  async function persist(p: Project) {
    await mkdir(dir(), { recursive: true })
    const tmp = `${file(p.id)}.tmp`
    await writeFile(tmp, JSON.stringify(p))
    for (let attempt = 0; ; attempt++) {
      try {
        return await rename(tmp, file(p.id))
      } catch (e) {
        if (attempt >= 8 || !['EPERM', 'EBUSY', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e
        await new Promise((r) => setTimeout(r, 50 * (attempt + 1)))
      }
    }
  }
  async function save(p: Project) {
    p.updatedAt = new Date().toISOString()
    cache.set(p.id, p)
    const snapshot = structuredClone(p)
    const next = (writing.get(p.id) ?? Promise.resolve()).catch(() => {}).then(() => (cache.has(p.id) ? persist(snapshot) : undefined))
    writing.set(p.id, next)
    await next
  }
  const load = async (id: string): Promise<Project> => {
    const hit = cache.get(id)
    if (hit) return hit
    const p = JSON.parse(await readFile(file(id), 'utf8')) as Project
    cache.set(id, p)
    return p
  }

  async function list(): Promise<ProjectSummary[]> {
    await mkdir(dir(), { recursive: true })
    const names = (await readdir(dir())).filter((n) => n.endsWith('.json'))
    const all = await Promise.all(names.map((n) => load(n.slice(0, -5)).catch(() => undefined)))
    return all
      .filter((p): p is Project => Boolean(p))
      .map((p) => ({
        id: p.id, title: p.title, prompt: p.prompt, createdAt: p.createdAt, status: p.status, residents: p.brief?.residents,
        totals: Object.fromEntries(Object.entries(p.variants ?? {}).map(([k, v]) => [k, v!.estimate.total])),
      }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  // --- Background jobs, one at a time ----------------------------------------------------------
  const queue: string[] = []
  let running = false
  const kick = () => {
    if (running || !queue.length) return
    running = true
    const id = queue.shift()!
    run(id)
      .catch(async (e) => {
        const p = await load(id).catch(() => undefined)
        if (!p) return
        p.status = 'failed'
        p.error = (e as Error).message
        for (const s of p.stages) if (s.status === 'running') s.status = 'failed'
        await save(p)
      })
      .finally(() => {
        running = false
        kick()
      })
  }

  async function run(id: string) {
    const p = await load(id)
    p.status = 'running'
    const stage = async (sid: StageId, work: () => Promise<string | undefined>) => {
      const s = p.stages.find((x) => x.id === sid)!
      s.status = 'running'
      await save(p)
      try {
        s.note = await work()
        s.status = s.status === 'running' ? 'done' : s.status
      } catch (e) {
        s.status = 'failed'
        s.note = (e as Error).message
        throw e
      }
      await save(p)
    }
    const ai = aiClient(key)

    const qwen = alem.key ? alem : undefined
    await stage('brief', async () => {
      const failed: string[] = []
      if (qwen) {
        try {
          p.brief = await briefFromQwen(qwen, p.prompt)
          return `Qwen ${qwen.model} (Alem Plus): ${p.brief.summary}`
        } catch (e) {
          failed.push(`Qwen: ${(e as Error).message}`)
        }
      }
      if (ai) {
        try {
          p.brief = await briefFromClaude(ai, p.prompt)
          return `Claude ${MODEL}: ${p.brief.summary}`
        } catch (e) {
          failed.push(`Claude: ${(e as Error).message}`)
        }
      }
      p.brief = briefFromRules(p.prompt)
      if (failed.length) {
        p.brief.notes.push(`Модель недоступна (${failed.join('; ')}) — запрос разобран правилами.`)
        return 'Разбор правилами (модель недоступна)'
      }
      return 'Разбор правилами: ключ модели (ALEM_API_KEY или ANTHROPIC_API_KEY) не задан на сервере'
    })
    const brief = p.brief!
    p.title = brief.summary

    let site: { center: [number, number]; movedM: number }
    await stage('site', async () => {
      site = await pickSite(root, brief.near, brief.bank, footprintM(brief.residents))
      return `Свободный участок у дороги в ${site.movedM} м от точки «${brief.nearLabel}»`
    })
    await stage('context', async () => {
      p.site = await siteContext(root, site.center, site.movedM)
      const c = p.site
      return `До дороги ${c.nearestRoad?.distanceM ?? '—'} м, подстанция в ${c.substation?.distanceM ?? '—'} м, школ в 2 км: ${c.schools.length}, остановок в 1,5 км: ${c.busStops.length}${c.gaps.length ? ` · ограничений данных: ${c.gaps.length}` : ''}`
    })
    await stage('needs', async () => {
      const n = needsOf(brief, p.site!)
      return `${n.flats} квартир, ${n.schoolPlaces} мест в школе (${n.newSchool ? 'новая школа' : 'есть школа рядом'}), ${n.kindergartenPlaces} мест в детсаду`
    })
    const build = () => {
      p.variants = Object.fromEntries(brief.variants.map((v) => [v, buildVariant(v, brief, p.site!, p.research?.rates, p.rateOverrides)]))
    }
    await stage('layout', async () => {
      build()
      return brief.variants.map((v) => `${p.variants![v]!.title}: ${p.variants![v]!.metrics.buildings.value} зданий`).join(' · ')
    })
    await stage('networks', async () => {
      const s = p.variants!.standard ?? Object.values(p.variants!)[0]!
      return `Вода ${s.metrics.water.value} м³/сут, электричество ${s.metrics.power.value} кВт, тепло ${s.metrics.heat.value} Гкал/ч, ${s.metrics.carsPeak.value} авт./ч в пик (вариант ${s.title})`
    })
    await stage('research', async () => {
      if (!ai) {
        p.research = {
          status: 'unavailable',
          message: qwen
            ? `У ${qwen.model} в Alem Plus нет веб-поиска, а без проверяемых ссылок компании и цены не подставляются. Поиск выполняет Claude с веб-поиском: задайте ANTHROPIC_API_KEY в .env.local на сервере.`
            : 'Поиск цен и компаний выполняет Claude с веб-поиском: задайте ANTHROPIC_API_KEY в .env.local на сервере.',
          rates: [], companies: [], searched: 0, dropped: 0,
        }
        p.stages.find((x) => x.id === 'research')!.status = 'skipped'
        return 'Пропущено: нет ключа Claude API'
      }
      try {
        p.research = await research(ai, p.site!, brief.residents)
      } catch (e) {
        p.research = { status: 'failed', message: (e as Error).message, rates: [], companies: [], searched: 0, dropped: 0 }
      }
      const r = p.research
      return r.status === 'done' ? `Цен с источником: ${r.rates.length}, компаний: ${r.companies.length}; отброшено без подтверждённого URL: ${r.dropped}` : r.message
    })
    await stage('estimate', async () => {
      build()
      return VARIANT_IDS.filter((v) => p.variants![v]).map((v) => `${p.variants![v]!.title}: ${(p.variants![v]!.estimate.total / 1e9).toFixed(1)} млрд ₸`).join(' · ')
    })
    await stage('review', async () => {
      if (!qwen) {
        p.stages.find((x) => x.id === 'review')!.status = 'skipped'
        return 'Пропущено: ALEM_API_KEY не задан'
      }
      try {
        p.review = await reviewWithQwen(qwen, p)
        return p.review.untraced.length ? `Готово; чисел без подтверждения в расчёте: ${p.review.untraced.length}` : 'Готово; все числа сверены с расчётом'
      } catch (e) {
        // The plan itself is complete: a failed review does not fail the project.
        p.stages.find((x) => x.id === 'review')!.status = 'skipped'
        return `Не удалось: ${(e as Error).message}`
      }
    })
    p.status = 'done'
    await save(p)
  }

  // --- HTTP ------------------------------------------------------------------------------------
  const send = (res: Parameters<Connect.NextHandleFunction>[1], status: number, body: unknown) => {
    res.statusCode = status
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.end(JSON.stringify(body))
  }
  const body = async (req: Parameters<Connect.NextHandleFunction>[0]) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>
  }

  const handler: Connect.NextHandleFunction = async (req, res) => {
    const url = (req.url ?? '/').split('?')[0]
    const m = /^\/projects\/([^/]+)$/.exec(url)
    try {
      if (req.method === 'GET' && url === '/status') return send(res, 200, { ai: Boolean(key || alem.key), model: alem.key ? `${alem.model} · Alem Plus` : MODEL, research: Boolean(key) })
      if (req.method === 'GET' && url === '/projects') return send(res, 200, await list())
      if (req.method === 'POST' && url === '/projects') {
        const prompt = String((await body(req)).prompt ?? '').trim()
        if (prompt.length < 10) return send(res, 400, { error: 'Опишите задачу подробнее (от 10 символов).' })
        if (prompt.length > 4000) return send(res, 400, { error: 'Запрос длиннее 4000 символов.' })
        const now = new Date().toISOString()
        const p: Project = {
          id: randomUUID(), title: prompt.slice(0, 80), prompt, createdAt: now, updatedAt: now, status: 'queued',
          stages: STAGES.map(([id, label]): Stage => ({ id, label, status: 'pending' })),
        }
        await save(p)
        queue.push(p.id)
        kick()
        return send(res, 202, p)
      }
      if (m && valid(m[1])) {
        const id = m[1]
        if (req.method === 'GET') return send(res, 200, await load(id))
        if (req.method === 'DELETE') {
          cache.delete(id)
          await writing.get(id)?.catch(() => {})
          await rm(file(id), { force: true })
          return send(res, 200, { ok: true })
        }
        if (req.method === 'PATCH') {
          const p = await load(id)
          if (p.status !== 'done' || !p.brief || !p.site) return send(res, 409, { error: 'Проект ещё не рассчитан.' })
          const raw = (await body(req)).rateOverrides as Record<string, unknown> | undefined
          p.rateOverrides = Object.fromEntries(Object.entries(raw ?? {}).filter(([k, v]) => /^[a-z0-9_]+$/.test(k) && typeof v === 'number' && v > 0 && v < 1e12)) as Record<string, number>
          p.variants = Object.fromEntries(p.brief.variants.map((v) => [v, buildVariant(v, p.brief!, p.site!, p.research?.rates, p.rateOverrides)]))
          if (p.review) p.review.stale = true
          await save(p)
          return send(res, 200, p)
        }
      }
      return send(res, 404, { error: 'not found' })
    } catch (e) {
      const err = e as NodeJS.ErrnoException
      return send(res, err.code === 'ENOENT' ? 404 : 500, { error: err.code === 'ENOENT' ? 'Проект не найден' : err.message })
    }
  }

  // Jobs that were running when the server stopped cannot resume: mark them so the user can restart.
  async function recover() {
    for (const s of await list().catch(() => [])) {
      if (s.status !== 'queued' && s.status !== 'running') continue
      const p = await load(s.id)
      p.status = 'failed'
      p.error = 'Сервер был перезапущен во время расчёта. Создайте проект заново.'
      await save(p)
    }
  }

  return {
    name: 'ai-city-planner-api',
    configResolved(config) {
      root = config.root
      key = loadEnv(config.mode, config.root, '').ANTHROPIC_API_KEY ?? ''
      alem = alemConfig(config.mode, config.root)
    },
    configureServer(server) {
      recover()
      server.middlewares.use('/api/planner', handler)
    },
    configurePreviewServer(server) {
      recover()
      server.middlewares.use('/api/planner', handler)
    },
  }
}
