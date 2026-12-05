// AI City Planner API: one request handler shared by the local Vite dev/preview server
// (server/vite-plugins.ts) and the Vercel function (api/planner.ts). Generation runs as a background
// job that saves the project after every stage; the page polls it.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'
import { buildVariant, footprintM, needsOf } from '../../src/planner/plan.js'
import { VARIANT_IDS, type Project, type ProjectSummary, type Stage, type StageId } from '../../src/planner/types.js'
import type { AlemConfig } from '../alem.js'
import { MODEL, aiClient, briefFromClaude, briefFromQwen, briefFromRules, research, reviewWithQwen } from './ai.js'
import { loadSnapshot, pickSite, siteContext } from './geo.js'
import { plotFilter, siteSuitability } from './terrain.js'
import type { ProjectStore } from './store.js'

const STAGES: [StageId, string][] = [
  ['brief', 'Анализ запроса'],
  ['site', 'Выбор территории по данным OSM'],
  ['context', 'Существующая инфраструктура вокруг'],
  ['terrain', 'Рельеф, затопления, грунт и ограничения'],
  ['needs', 'Расчёт потребностей района'],
  ['layout', 'Три варианта планировки и 3D-модели'],
  ['networks', 'Инженерные сети и транспорт'],
  ['research', 'Поиск цен, компаний и поставщиков'],
  ['estimate', 'Смета в тенге'],
  ['review', 'AI-заключение по вариантам'],
]

/** A job silent for this long was cut off (server restart or function time limit). */
const STALE_MS = 6 * 60 * 1000

export interface PlannerOptions {
  /** Project root: public/data is read from here. */
  root: string
  anthropicKey: string
  alem: AlemConfig
  store: ProjectStore
  /** Keeps a job running after the response is sent (Vercel: waitUntil). */
  background: (job: Promise<void>) => void
  /** Wall-clock budget of one job, ms (Vercel: a little under the function's maxDuration). */
  budgetMs?: number
}

export function createPlannerHandler(opts: PlannerOptions) {
  const valid = (id: string) => /^[a-f0-9-]{36}$/.test(id)
  const load = (id: string) => opts.store.load(id)
  async function save(p: Project) {
    p.updatedAt = new Date().toISOString()
    await opts.store.save(p)
  }

  async function expireStale(p: Project) {
    if ((p.status === 'queued' || p.status === 'running') && Date.now() - Date.parse(p.updatedAt) > STALE_MS) {
      // With the estimate done, the plan is complete: only the written review was lost.
      const complete = p.stages.find((s) => s.id === 'estimate')?.status === 'done'
      p.status = complete ? 'done' : 'failed'
      if (!complete) p.error = 'Расчёт прерван (перезапуск сервера или лимит времени). Создайте проект заново.'
      for (const s of p.stages)
        if (s.status === 'running' || s.status === 'pending') Object.assign(s, complete ? { status: 'skipped', note: 'Не уложилось в лимит времени сервера' } : { status: 'failed' })
      await save(p)
    }
    return p
  }

  async function list(): Promise<ProjectSummary[]> {
    const all = await opts.store.all()
    return all
      .map((p) => ({
        id: p.id, title: p.title, prompt: p.prompt, createdAt: p.createdAt, status: p.status, residents: p.brief?.residents,
        totals: Object.fromEntries(Object.entries(p.variants ?? {}).map(([k, v]) => [k, v!.estimate.total])),
      }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  const job = (id: string) =>
    run(id).catch(async (e) => {
      const p = await load(id).catch(() => undefined)
      if (!p) return
      p.status = 'failed'
      p.error = (e as Error).message
      for (const s of p.stages) if (s.status === 'running') s.status = 'failed'
      await save(p)
    })

  async function run(id: string) {
    const p = await load(id)
    if (!p) return
    p.status = 'running'
    const deadline = Date.now() + (opts.budgetMs ?? Infinity)
    const left = () => deadline - Date.now()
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
    const ai = aiClient(opts.anthropicKey)

    const qwen = opts.alem.key ? opts.alem : undefined
    await stage('brief', async () => {
      const failed: string[] = []
      if (qwen) {
        try {
          p.brief = await briefFromQwen(qwen, p.prompt, AbortSignal.timeout(Math.max(1000, Math.min(150_000, left() - 120_000))))
          return `Разобрано моделью: ${p.brief.summary}`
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
    let filtered = false
    const sizeM = footprintM(brief.residents)
    await stage('site', async () => {
      // First choice: free land that never flooded, is not low-lying and lies outside the river zone.
      const city = (await loadSnapshot(opts.root)).city
      const accept = await plotFilter(opts.root, city, sizeM).catch(() => undefined)
      if (accept) {
        try {
          site = await pickSite(opts.root, brief.near, brief.bank, sizeM, accept)
          filtered = true
          return `Свободный участок у дороги вне пойм и водоохранной зоны, в ${site.movedM} м от точки «${brief.nearLabel}»`
        } catch {
          // none nearby: fall back to any free plot and let the terrain check report the risks
        }
      }
      site = await pickSite(opts.root, brief.near, brief.bank, sizeM)
      return `Свободный участок у дороги в ${site.movedM} м от точки «${brief.nearLabel}»${accept ? ' (участков без рисков рядом нет — см. проверку территории)' : ''}`
    })
    await stage('context', async () => {
      p.site = await siteContext(opts.root, site.center, site.movedM)
      const c = p.site
      return `До дороги ${c.nearestRoad?.distanceM ?? '—'} м, подстанция в ${c.substation?.distanceM ?? '—'} м, школ в 2 км: ${c.schools.length}, остановок в 1,5 км: ${c.busStops.length}${c.gaps.length ? ` · ограничений данных: ${c.gaps.length}` : ''}`
    })
    await stage('terrain', async () => {
      p.terrain = await siteSuitability(opts.root, (await loadSnapshot(opts.root)).city, p.site!, sizeM, filtered)
      const t = p.terrain
      return `${t.verdict === 'suitable' ? 'Пригоден' : t.verdict === 'caution' ? 'Пригоден с оговорками' : 'Есть ограничения'}${t.elevation ? ` · ${t.elevation.aboveRiver} м над рекой` : ''} · ${t.checks.find((c) => c.id === 'flood')?.value}`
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
            ? 'У подключённой модели нет веб-поиска, а без проверяемых ссылок компании и цены не подставляются. Поиск выполняет Claude с веб-поиском: задайте ANTHROPIC_API_KEY в переменных окружения сервера.'
            : 'Поиск цен и компаний выполняет Claude с веб-поиском: задайте ANTHROPIC_API_KEY в переменных окружения сервера.',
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
      // The plan is saved already; the review gets what is left of the time budget.
      if (left() < 40_000) {
        p.stages.find((x) => x.id === 'review')!.status = 'skipped'
        return 'Пропущено: не осталось времени в лимите сервера'
      }
      try {
        p.review = await reviewWithQwen(qwen, p, AbortSignal.timeout(Math.min(300_000, left() - 10_000)))
        return p.review.untraced.length ? `Готово; чисел без подтверждения в расчёте: ${p.review.untraced.length}` : 'Готово; все числа сверены с расчётом'
      } catch (e) {
        // The plan itself is complete: a failed review does not fail the project.
        p.stages.find((x) => x.id === 'review')!.status = 'skipped'
        const timedOut = (e as Error).name === 'TimeoutError' || (e as Error).name === 'AbortError'
        return timedOut ? 'Не уложилось в лимит времени сервера' : `Не удалось: ${(e as Error).message}`
      }
    })
    p.status = 'done'
    await save(p)
  }

  // --- HTTP ------------------------------------------------------------------------------------
  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.statusCode = status
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.end(JSON.stringify(body))
  }
  const body = async (req: IncomingMessage) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>
  }

  return async (req: IncomingMessage, res: ServerResponse) => {
    const url = (req.url ?? '/').split('?')[0]
    const m = /^\/projects\/([^/]+)$/.exec(url)
    try {
      if (req.method === 'GET' && url === '/status') return send(res, 200, { ai: Boolean(opts.anthropicKey || opts.alem.key), model: opts.alem.key ? `${opts.alem.model} · Alem Plus` : MODEL, research: Boolean(opts.anthropicKey) })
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
        opts.background(job(p.id))
        return send(res, 202, p)
      }
      if (m && valid(m[1])) {
        const id = m[1]
        const p = await load(id)
        if (!p) return send(res, 404, { error: 'Проект не найден' })
        if (req.method === 'GET') return send(res, 200, await expireStale(p))
        if (req.method === 'DELETE') {
          await opts.store.remove(id)
          return send(res, 200, { ok: true })
        }
        if (req.method === 'PATCH') {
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
      return send(res, 500, { error: (e as Error).message })
    }
  }

}
