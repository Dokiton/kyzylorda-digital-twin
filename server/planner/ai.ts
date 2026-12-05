// Claude on the server side of the AI City Planner. The API key never leaves the server.
// 1) briefFromClaude: reads the free-text request into planning parameters (structured output).
// 2) research: web search for published unit prices and real Kazakh companies. A rate or company
//    is kept only if its source URL was actually returned by the search in this run.
import Anthropic from '@anthropic-ai/sdk'
import { DISTRICT_SITE } from '../../src/sim/district.js'
import { RATES } from '../../src/planner/norms.js'
import type { Brief, Company, LngLat, Project, Research, ResearchedRate, Review, SiteContext, VariantId } from '../../src/planner/types.js'
import { alemChat, type AlemConfig } from '../alem.js'
import { VARIANT_IDS } from '../../src/planner/types.js'

export const MODEL = 'claude-opus-5-5'
const FALLBACK_BETA = 'server-side-fallback-2026-07-01'

export const PLACES: Record<string, { at: LngLat; bank: 'L' | 'R' | 'any'; label: string }> = {
  left_bank: { at: DISTRICT_SITE, bank: 'L', label: 'Левый берег' },
  right_bank: { at: [65.515, 44.852], bank: 'R', label: 'Правый берег' },
  center: { at: [65.5092, 44.8488], bank: 'R', label: 'центр города' },
  any: { at: DISTRICT_SITE, bank: 'any', label: 'Кызылорда' },
}

const COMPONENTS: [RegExp, string][] = [
  [/жил|дом|квартир|үй/i, 'жилые дома'],
  [/дорог|улиц|перекр|жол/i, 'дороги и перекрёстки'],
  [/парков/i, 'парковки'],
  [/горяч|гвс/i, 'горячее водоснабжение'],
  [/холодн|водоснаб|водопровод|су /i, 'холодное водоснабжение'],
  [/отоплен|тепл/i, 'отопление'],
  [/электр|энерг/i, 'электроснабжение'],
  [/канализ|водоотвед/i, 'канализация'],
  [/магазин|торгов|дүкен/i, 'магазины'],
  [/зелён|зелен|парк|сквер|озелен/i, 'зелёные зоны'],
  [/транспорт|автобус|остановк/i, 'общественный транспорт'],
  [/школ|мектеп/i, 'школа'],
  [/детск|сад|балабақша/i, 'детский сад'],
]

/** Rule-based reading of the request, used without an API key and as a check on Claude's numbers. */
export function briefFromRules(prompt: string): Brief {
  const text = prompt.replace(/ /g, ' ')
  const num = (re: RegExp) => {
    const m = re.exec(text)
    return m ? Number(m[1].replace(/[\s ]/g, '')) : undefined
  }
  const people = num(/(\d[\d\s]{0,8}\d|\d)\s*(?:тыс\.?\s*)?(?:жител|человек|чел\b|тұрғын|адам)/i)
  const thousands = /\d\s*тыс\.?\s*(?:жител|человек|чел)/i.test(text) ? 1000 : 1
  const flats = num(/(\d[\d\s]{0,8}\d|\d)\s*(?:квартир|пәтер)/i)
  const residents = people ? people * thousands : flats ? Math.round(flats * 2.8) : 1000
  const place = /лев[а-яё]*\s+берег|сол жағалау|левобереж/i.test(text) ? 'left_bank' : /прав[а-яё]*\s+берег|оң жағалау|правобереж/i.test(text) ? 'right_bank' : /центр/i.test(text) ? 'center' : 'any'
  const p = PLACES[place]
  const components = COMPONENTS.filter(([re]) => re.test(text)).map(([, c]) => c)
  return {
    summary: `Жилой микрорайон на ${residents.toLocaleString('ru-RU')} жителей, ${p.label}`,
    residents,
    bank: p.bank,
    near: p.at,
    nearLabel: p.label,
    components: components.length ? components : ['жилые дома', 'дороги и перекрёстки', 'инженерные сети'],
    variants: VARIANT_IDS,
    notes: people || flats ? [] : ['Число жителей в запросе не найдено — принято 1000.'],
    parsedBy: 'rules',
  }
}

let client: Anthropic | undefined
export function aiClient(key: string): Anthropic | undefined {
  if (!key) return undefined
  client ??= new Anthropic({ apiKey: key, maxRetries: 2, timeout: 10 * 60 * 1000 })
  return client
}

const BRIEF_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'residents', 'place', 'components', 'notes', 'variants'],
  properties: {
    summary: { type: 'string', description: 'One sentence in Russian: what is to be designed and where.' },
    residents: { type: 'integer', description: 'Number of residents. If only flats are given, flats × 2.8.' },
    place: { type: 'string', enum: ['left_bank', 'right_bank', 'center', 'any'] },
    components: { type: 'array', items: { type: 'string' }, description: 'Requested elements, in Russian, short.' },
    variants: { type: 'array', items: { type: 'string', enum: VARIANT_IDS } },
    notes: { type: 'array', items: { type: 'string' }, description: 'Ambiguities or requirements the plan cannot meet, in Russian.' },
  },
}

const BRIEF_SYSTEM =
  'You turn a city planning request for Kyzylorda, Kazakhstan into parameters. The Syr Darya splits the city: right bank = historic centre, left bank (Сол жағалау) = new district. Do not invent numbers that are not in the request; put ambiguities into notes. Always include all three variants economy, standard, premium unless the user explicitly asks for fewer.'

interface BriefJson { summary: string; residents: number; place: string; components: string[]; variants: VariantId[]; notes: string[] }

function briefFromJson(j: BriefJson, prompt: string, parsedBy: Brief['parsedBy'], model: string): Brief {
  if (!Number.isFinite(j.residents) || !Array.isArray(j.components)) throw new Error(`${model} вернул неполный разбор`)
  const p = PLACES[j.place] ?? PLACES.any
  const rules = briefFromRules(prompt)
  const notes = [...(j.notes ?? [])]
  // The numbers drive everything downstream: if the model and the parser disagree, say so.
  if (rules.notes.length === 0 && Math.abs(rules.residents - j.residents) > 0.05 * rules.residents)
    notes.push(`Число жителей: ${model} прочитал ${j.residents}, разбор текста — ${rules.residents}. Использовано значение модели.`)
  const variants = Array.isArray(j.variants) ? VARIANT_IDS.filter((v) => j.variants.includes(v)) : []
  return {
    summary: j.summary || rules.summary,
    residents: Math.max(50, Math.min(100_000, Math.round(j.residents))),
    bank: p.bank,
    near: p.at,
    nearLabel: p.label,
    components: j.components,
    variants: variants.length ? variants : VARIANT_IDS,
    notes,
    parsedBy,
  }
}

export async function briefFromClaude(ai: Anthropic, prompt: string): Promise<Brief> {
  const res = await ai.beta.messages.create({
    model: MODEL,
    max_tokens: 4000,
    system: BRIEF_SYSTEM,
    messages: [{ role: 'user', content: prompt }],
    output_config: { effort: 'low', format: { type: 'json_schema', schema: BRIEF_SCHEMA } },
    betas: [FALLBACK_BETA],
    fallbacks: 'default',
  })
  if (res.stop_reason === 'refusal') throw new Error('Запрос отклонён фильтрами безопасности модели')
  const text = res.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('')
  return briefFromJson(JSON.parse(text) as BriefJson, prompt, 'claude', 'Claude')
}

/** Qwen on Alem Plus with a JSON-schema response format (checked to work with qwen3-8). */
export async function briefFromQwen(cfg: AlemConfig, prompt: string, signal?: AbortSignal): Promise<Brief> {
  const res = await alemChat(cfg, {
    messages: [{ role: 'system', content: `${BRIEF_SYSTEM} Answer with JSON only. summary: one sentence up to 20 words; components: 2–4 words each; summary, components and notes in Russian.` }, { role: 'user', content: prompt }],
    response_format: { type: 'json_schema', json_schema: { name: 'brief', strict: true, schema: BRIEF_SCHEMA } },
    // qwen3-8 reasons before answering (3–12k tokens in tests): the limit must leave room for both.
    max_tokens: 16000,
  }, signal)
  const choice = res.choices[0]
  if (choice?.finish_reason === 'length') throw new Error('Модель не уложилась в лимит токенов')
  const text = choice?.message.content ?? ''
  const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)
  return briefFromJson(JSON.parse(json) as BriefJson, prompt, 'qwen', 'модель')
}

// --- AI review of the computed variants -------------------------------------------------------

const REVIEW_SYSTEM = `Ты — главный архитектор-градостроитель. Тебе дают результаты расчёта трёх вариантов застройки нового микрорайона Кызылорды (данные модели, JSON).
Напиши заключение на русском: 1) пригоден ли участок (рельеф, затопления, грунт, водоохранные зоны из terrain) — одной-двумя фразами; 2) какой вариант рекомендуешь и почему; 3) главные риски каждого варианта (транспорт, сети, школа, парковки, бюджет); 4) что проверить или запросить до проекта (изыскания из terrain.surveys, технические условия, коммерческие предложения).
Пиши связным деловым языком для акимата: не перечисляй все показатели подряд, бери 2–4 самых важных числа на вариант и всегда с единицами измерения (млрд ₸, кВт, авт./ч, %, мест).
Строгие правила: используй ТОЛЬКО числа из JSON, без пересчётов и новых оценок; не называй компании, цены и нормативы, которых нет в JSON; если данных не хватает — так и скажи. Не больше 200 слов, простой текст с короткими пунктами, без таблиц и markdown-заголовков.`

// The key numbers only: a long list makes qwen3-8 reason past its output limit.
const REVIEW_METRICS = ['buildings', 'resGfa', 'density', 'greenPerResident', 'schoolPlaces', 'parkingNeed', 'parkingProvided', 'power', 'heat', 'carsPeak', 'gateLoad', 'buses']

/** Facts the review may use: the variants' metrics and estimates, flattened. */
function reviewFacts(p: Project) {
  return {
    request: p.brief?.summary,
    site: p.site && { bank: p.site.bank, road_m: p.site.nearestRoad?.distanceM, substation_m: p.site.substation?.distanceM, chp_m: p.site.chp?.distanceM, schools_within_2km: p.site.schools.length, bus_stops_within_1500m: p.site.busStops.length, data_gaps: p.site.gaps },
    variants: Object.fromEntries(Object.entries(p.variants ?? {}).map(([id, v]) => [id, {
      concept: v!.concept,
      estimate_total_bln_kzt: Math.round(v!.estimate.total / 1e8) / 10,
      per_resident_mln_kzt: Math.round(v!.estimate.perResidentKzt / 1e5) / 10,
      metrics: Object.fromEntries(REVIEW_METRICS.filter((k) => v!.metrics[k]).map((k) => { const m = v!.metrics[k]; return [m.label, `${m.value} ${m.unit}`] })),
    }])),
    terrain: p.terrain && { verdict: p.terrain.verdict, findings: p.terrain.checks.map((c) => `${c.label}: ${c.value} (${c.level})`), surveys: p.terrain.surveys },
    estimate_note: p.research?.status === 'done' ? 'часть ставок подтверждена источниками' : 'все ставки сметы — допущения без подтверждённых цен, нужны КП',
  }
}

const numbersIn = (s: string) =>
  [...s.replace(/(\d)[\s\u00a0](?=\d{3}\b)/g, '$1').matchAll(/\d+(?:[.,]\d+)?/g)].map((m) => Number(m[0].replace(',', '.'))).filter((n) => Number.isFinite(n))

/** Numbers in the review that cannot be traced to the facts (small counts and list markers are ignored). */
export function untracedNumbers(text: string, facts: unknown): number[] {
  const known = numbersIn(JSON.stringify(facts))
  const ok = (n: number) => n <= 10 || known.some((k) => Math.abs(k - n) <= Math.max(0.051, Math.abs(k) * 0.01) || Math.abs(k / 1000 - n) <= 0.051 * Math.max(1, n) || Math.abs(k / 1e6 - n) <= 0.051 * Math.max(1, n))
  return [...new Set(numbersIn(text).filter((n) => !ok(n)))]
}

export async function reviewWithQwen(cfg: AlemConfig, p: Project, signal?: AbortSignal): Promise<Review> {
  const facts = reviewFacts(p)
  const res = await alemChat(cfg, {
    messages: [{ role: 'system', content: REVIEW_SYSTEM }, { role: 'user', content: JSON.stringify(facts) }],
    max_tokens: 32000,
  }, signal)
  if (res.choices[0]?.finish_reason === 'length') throw new Error('Модель не уложилась в лимит токенов')
  const text = (res.choices[0]?.message.content ?? '').replace(/^\s+/, '').replace(/\*\*/g, '').trim()
  if (!text) throw new Error('Модель не вернула текст заключения')
  return { text, model: `${cfg.model} (Alem Plus)`, untraced: untracedNumbers(text, facts) }
}

const RESEARCH_SYSTEM = `You are a construction cost researcher for Kazakhstan. Use web search to find:
1) Published unit prices in KZT for the rate keys listed by the user (official statistics such as stat.gov.kz / Бюро национальной статистики, akimat tenders on goszakup.gov.kz, supplier price lists, news citing official figures). Prefer Kyzylorda region, then Kazakhstan; prefer the latest year.
2) Real companies that could build or supply the project in or near Kyzylorda: developers, general contractors, road builders, utility contractors, concrete/rebar/pipe/cable suppliers, design institutes, and the city utility providers.

Rules — strict:
- Every rate and company MUST cite a URL that appeared in your web search results in this conversation. No URL → leave it out.
- Never estimate or invent a price, company, phone number, or availability. If you could not find a published figure for a key, omit that key.
- A rate must be in KZT for the unit given; convert only when the source states the unit (e.g. price per tonne). Put the exact sentence or table cell you relied on into "quote" (short, in the source language).
- For companies give only facts stated by the source: name, what they do, city, website if shown.

Final answer: ONLY a JSON object, no prose, no code fences:
{"rates":[{"key":"…","value":123,"unit":"…","source_title":"…","source_url":"…","quote":"…"}],
 "companies":[{"name":"…","role":"developer|contractor|supplier|design|utility","services":"…","city":"…","website":"…","source_title":"…","source_url":"…"}]}`

const norm = (u: string) => {
  try {
    const x = new URL(u)
    return `${x.hostname.replace(/^www\./, '')}${x.pathname.replace(/\/$/, '')}`
  } catch {
    return u
  }
}

export async function research(ai: Anthropic, site: SiteContext, residents: number, signal?: AbortSignal): Promise<Research> {
  const keys = Object.entries(RATES).map(([k, r]) => `- ${k}: ${r.label}, KZT per ${r.unit} (search hint: ${r.search})`)
  const user = `Project: residential district for ${residents} residents in Kyzylorda, Kazakhstan (${site.bank === 'L' ? 'left bank' : site.bank === 'R' ? 'right bank' : 'city'}).
Rate keys (housing_m2 = average construction cost of 1 m² of residential buildings):
${keys.join('\n')}

Find as many published rates as you can (at least housing_m2, concrete_m3, rebar_t, road_m2) and 6–15 real companies across the roles. Today is ${new Date().toISOString().slice(0, 10)}.`

  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: 'user', content: user }]
  const seen = new Set<string>()
  const content: Anthropic.Beta.BetaContentBlock[] = []
  for (let turn = 0; turn < 5; turn++) {
    const res = await ai.beta.messages.create(
      {
        model: MODEL,
        max_tokens: 32000,
        system: RESEARCH_SYSTEM,
        messages,
        tools: [{ type: 'web_search_20260209', name: 'web_search', max_uses: 14, user_location: { type: 'approximate', country: 'KZ', city: 'Kyzylorda' } }],
        output_config: { effort: 'medium' },
        betas: [FALLBACK_BETA],
        fallbacks: 'default',
      },
      { signal },
    )
    content.push(...res.content)
    if (res.stop_reason === 'refusal') return { status: 'failed', message: 'Запрос отклонён фильтрами безопасности модели.', rates: [], companies: [], searched: 0, dropped: 0 }
    if (res.stop_reason !== 'pause_turn') break
    // Long searches pause; send the turn back to let the server continue it.
    messages.push({ role: 'assistant', content: res.content as Anthropic.Beta.BetaContentBlockParam[] })
  }

  for (const b of content) {
    if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) for (const r of b.content) if (r.type === 'web_search_result') seen.add(norm(r.url))
    if (b.type === 'text') for (const c of b.citations ?? []) if ('url' in c && typeof c.url === 'string') seen.add(norm(c.url))
  }
  const text = content.filter((b) => b.type === 'text').map((b) => (b as Anthropic.Beta.BetaTextBlock).text).join('\n')
  const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)
  let parsed: { rates?: Record<string, unknown>[]; companies?: Record<string, unknown>[] } = {}
  try {
    parsed = JSON.parse(json)
  } catch {
    return { status: 'failed', message: 'Claude не вернул результат поиска в ожидаемом формате.', rates: [], companies: [], searched: seen.size, dropped: 0 }
  }
  const today = new Date().toISOString().slice(0, 10)
  let dropped = 0
  const verified = (url: unknown) => {
    const ok = typeof url === 'string' && seen.has(norm(url))
    if (!ok) dropped++
    return ok
  }
  const rates: ResearchedRate[] = (parsed.rates ?? []).flatMap((r) =>
    typeof r.key === 'string' && r.key in RATES && typeof r.value === 'number' && r.value > 0 && verified(r.source_url)
      ? [{ key: r.key, value: r.value, unit: String(r.unit ?? RATES[r.key].unit), quote: r.quote ? String(r.quote) : undefined, source: { title: String(r.source_title ?? r.source_url), url: String(r.source_url), accessed: today } }]
      : [],
  )
  const ROLES = ['developer', 'contractor', 'supplier', 'design', 'utility']
  const companies: Company[] = (parsed.companies ?? []).flatMap((c) =>
    typeof c.name === 'string' && c.name.trim() && verified(c.source_url)
      ? [{
          name: c.name.trim(), role: (ROLES.includes(String(c.role)) ? c.role : 'contractor') as Company['role'], services: String(c.services ?? ''),
          city: c.city ? String(c.city) : undefined, website: typeof c.website === 'string' && /^https?:\/\//.test(c.website) ? c.website : undefined,
          source: { title: String(c.source_title ?? c.source_url), url: String(c.source_url), accessed: today },
        }]
      : [],
  )
  // One rate per key: keep the first (Claude is asked to put the best source first).
  const unique = rates.filter((r, i) => rates.findIndex((x) => x.key === r.key) === i)
  return { status: 'done', rates: unique, companies, searched: seen.size, dropped }
}
