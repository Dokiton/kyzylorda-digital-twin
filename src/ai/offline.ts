// Offline mode of the assistant: without a Claude API key, common requests in Russian and Kazakh are
// matched by keywords and run through the same tools. It understands far less than the LLM.
import type { ToolOutcome } from './tools'

type Call = { name: string; input: Record<string, unknown> }

const NUMBER_WORDS: [RegExp, number][] = [
  [/^(одн|один|перв|бір)/, 1], [/^(дв|екі)/, 2], [/^(тр|үш)/, 3], [/^(четыр|төрт)/, 4], [/^(пят|бес)/, 5],
  [/^(шест|алты)/, 6], [/^(сем|жеті)/, 7], [/^(восьм|восем|сегіз)/, 8], [/^(девят|тоғыз)/, 9], [/^(десят|он)$/, 10],
]

function numberIn(text: string, after: RegExp): number | undefined {
  const m = text.match(new RegExp(`${after.source}\\s*([\\d\\s]+|[а-яәіңғүұқөһё]+)`, 'i'))
  if (!m) return undefined
  const raw = m[1].trim()
  const digits = Number(raw.replace(/\s/g, ''))
  if (Number.isFinite(digits) && raw.match(/\d/)) return digits
  return NUMBER_WORDS.find(([re]) => re.test(raw))?.[1]
}

/** "на 500 квартир", "800 пәтер", "15 000 жителей". */
function countBefore(text: string, unit: RegExp): number | undefined {
  const m = text.match(new RegExp(`(\\d[\\d\\s]*)\\s*${unit.source}`, 'i'))
  return m ? Number(m[1].replace(/\s/g, '')) : undefined
}

function place(text: string, hasSelection: boolean) {
  if (/(этом|этот|эту|здесь|выбранн|выделенн|осы|таңдал|мұнда)/i.test(text) && hasSelection) return { kind: 'selection' }
  if (/(лев|сол жағалау)/i.test(text)) return { kind: 'left_bank' }
  if (/(прав|оң жағалау)/i.test(text)) return { kind: 'right_bank' }
  if (/(центр|орталы)/i.test(text)) return { kind: 'center' }
  return hasSelection ? { kind: 'selection' } : { kind: 'left_bank' }
}

/** Tool calls for a request, or an empty list if it is not understood. */
export function parseOffline(text: string, hasSelection: boolean): Call[] {
  const t = text.toLowerCase()
  const calls: Call[] = []

  if (/(сброс|отмени|начать заново|исходн|бастапқы|қайтар)/.test(t)) return [{ name: 'reset_scenario', input: {} }]

  if (/(жк|жил(ой|ого) комплекс|тұрғын үй|квартир|пәтер|жител)/.test(t) && /(постро|добав|созда|сал|сал[уы]|сыз|сценари|если)/.test(t)) {
    const flats = countBefore(t, /(квартир|пәтер|кв\.?)/)
    const residents = countBefore(t, /(жител|тұрғын)/)
    calls.push({ name: 'build_residential', input: { flats: flats ?? (residents ? undefined : 500), residents, place: place(t, hasSelection) } })
  }
  if (/(школ|мектеп)/.test(t) && /(добав|постро|сал|созда|если)/.test(t)) calls.push({ name: 'add_facility', input: { type: 'school', place: place(t, hasSelection) } })
  if (/(больниц|аурухан)/.test(t)) calls.push({ name: 'add_facility', input: { type: 'hospital', place: place(t, hasSelection) } })
  if (/(трц|торгов|сауда орталы)/.test(t)) calls.push({ name: 'add_facility', input: { type: 'mall', place: place(t, hasSelection) } })

  if (/(мост|көпір)/.test(t) && /(перекр|закр|ремонт|жаб|жөнде)/.test(t)) {
    const m32 = /(м-?32|южн|оңтүст|обход)/.test(t)
    calls.push({ name: 'close_bridge', input: { bridge: m32 ? 'bridge-m32' : 'bridge-central', lanes: numberIn(t, /(закрыть|закрой|перекрыть)/) ?? (m32 ? 2 : 4) } })
  }
  if (/(солнеч|панел|күн панел|күн энерг)/.test(t)) calls.push({ name: 'set_solar', input: { adoption: 0.3, storage_hours: 2 } })
  if (/(озелен|деревь|полив|арык|ағаш|суар)/.test(t)) calls.push({ name: 'set_greening', input: { greening: 1, smart_irrigation: true } })

  if (/(пожар|өрт|авари|дтп|апат|хим|выброс)/.test(t)) {
    const kind = /(хим|выброс)/.test(t) ? 'chemical' : /(пожар|өрт)/.test(t) ? 'fire' : 'accident'
    calls.push({ name: 'simulate_incident', input: { kind, place: place(t, hasSelection) } })
  }

  if (/(покажи|найди|где|все|көрсет|барлық)/.test(t) && /(школ|мектеп|гимназ|лице)/.test(t) && !calls.length) calls.push({ name: 'find_buildings', input: { schools_only: true } })

  const floors = numberIn(t, /(выше|более|больше|свыше|от|жоғары|астам)/)
  if (/(здани|дом|ғимарат|үй)/.test(t) && /(этаж|қабат)/.test(t) && !calls.length) {
    const lowerThan = /(ниже|меньше|до|төмен)/.test(t)
    const n = floors ?? numberIn(t, /(ниже|меньше|до|төмен)/) ?? 5
    calls.push({ name: 'find_buildings', input: lowerThan ? { max_floors: n - 1 } : { min_floors: /(от|не ниже)/.test(t) ? n : n + 1 } })
  }

  if (/(перегруз|затор|пробк|загружен|кептеліс|жүктеме|альтернатив|маршрут)/.test(t) && !calls.some((c) => c.name === 'close_bridge'))
    calls.push({ name: 'show_congestion', input: { hour: /(утр|таң|8)/.test(t) ? 8 : 18 } })
  if (/(сравни|до и после|салыстыр|разниц)/.test(t)) calls.push({ name: 'compare_with_baseline', input: {} })
  if (!calls.length && /(состояни|ситуаци|сводк|жағдай|статус|покажи город)/.test(t)) calls.push({ name: 'city_status', input: {} })
  return calls
}

/** A plain-language account of a tool result, for the offline mode where no LLM writes the answer. */
export function summarize(name: string, out: ToolOutcome): string {
  const d = out.data as Record<string, unknown>
  const impact = (d.impact ?? d.details) as { changes?: { metric: string; before: number; after: number; unit: string }[]; nearest_substation?: { name: string; peak_load_after_pct: number; red_zone: boolean }; substations_in_red_zone?: string[] } | undefined
  const lines = [out.note]
  const n = (v: number) => v.toLocaleString('ru-RU')
  if (name === 'compare_with_baseline') {
    for (const m of (d.metrics as { metric: string; before: number; after: number; unit: string }[]) ?? []) lines.push(`• ${m.metric}: ${n(m.before)} → ${n(m.after)} ${m.unit}`)
  } else if (impact?.changes) {
    for (const m of impact.changes.slice(0, 6)) lines.push(`• ${m.metric}: ${n(m.before)} → ${n(m.after)} ${m.unit}`)
    const sub = impact.nearest_substation
    if (sub) lines.push(`• Ближайшая подстанция (${sub.name}): пик ${sub.peak_load_after_pct} %${sub.red_zone ? ' — красная зона' : ''}`)
  }
  if (name === 'show_congestion') for (const r of ((d.roads as { name: string; load_pct: number }[]) ?? []).slice(0, 5)) lines.push(`• ${r.name}: ${r.load_pct} %`)
  if (name === 'find_buildings') for (const b of ((d.tallest as { name: string; floors: number }[]) ?? []).slice(0, 5)) lines.push(`• ${b.name}: ${b.floors} эт.`)
  if (name === 'simulate_incident') {
    const ev = d.evacuation as Record<string, { p95_minutes: number }>
    for (const [k, v] of Object.entries(ev ?? {})) lines.push(`• ${k}: эвакуация 95 % за ${n(v.p95_minutes)} мин`)
    const crew = d.fire_crew as { from: string; minutes: number } | undefined
    if (crew) lines.push(`• Пожарный расчёт: ${n(crew.minutes)} мин, ${crew.from}`)
  }
  return lines.join('\n')
}
