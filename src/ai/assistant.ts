// AI City Assistant: Claude reads the request, calls the twin's tools (src/ai/tools.ts), and answers
// from what the tools return. The loop runs in the browser so tools can change the map directly.
import type Anthropic from '@anthropic-ai/sdk'
import { FALLBACK_BETA, MODEL, claude } from './claude'
import { TOOLS, type ToolOutcome } from './tools'

export const SYSTEM = `You are the AI City Assistant of the digital twin of Kyzylorda, Kazakhstan: a 3D model of the city built on OpenStreetMap with a what-if engine for traffic, power, water and summer heat.

Users are city officials, urban planners and jury members. They write in Russian or Kazakh; answer in the language of their last message.

How to work:
- Act through the tools. When the user asks to build, close, add, show, find, compare or simulate something, call the matching tool so the 3D map and the panels change. Do not only describe what would happen.
- Every number in your answer must come from a tool result in this conversation. If the tools cannot answer, say what is missing.
- Loads are model estimates: buildings and roads come from OSM, while traffic, power and water loads come from synthetic profiles calibrated on building size and floors. Say so briefly when you give numbers for decisions; never present them as utility or akimat data.
- Evacuation routes inside buildings are not modelled (no verified building plans). Never invent stairs, exits or indoor routes.
- "This district", "here" or "the selected building" means the user's selection on the map: use place kind "selection". If nothing is selected, the tool says so; then ask the user to click a building or draw an area, or offer a named place.
- After a scenario change, report what matters: residents added, bridge loads, the nearest substation's peak load and whether it is in the red zone (>85 %), congested roads (load ≥100 %), water demand. Then one line on what could relieve the problem, if anything is in the red.
- Scenario changes accumulate (a complex, then a school, then solar…). Use reset_scenario only when the user asks to start over or to undo everything.

Kyzylorda facts for orientation: the Syr Darya divides the city; the right bank is the historic centre, the left bank (Сол жағалау) is the new fast-growing district. Two bridges cross the river: the Central bridge (4 lanes) and the M-32 bypass bridge in the south (2 lanes); they are the bottleneck of commuting between banks. Main avenues: Абая, Жібек жолы, Назарбаева, Қорқыт Ата. Summer reaches +40…+45 °C; ~300 sunny days a year. Drinking water (ауыз су) and irrigation water from canals and aryks (аяқ су) are separate.

Style: short and concrete. Lead with the result, then 3–6 bullet points with numbers, no long preambles. Plain text with simple bullets; no tables.`

export type ChatEvent =
  | { kind: 'text'; text: string }
  | { kind: 'tool'; name: string; note: string; error?: boolean }

const MAX_STEPS = 10

/**
 * One user turn: sends the conversation, runs the tools Claude asks for, and repeats until Claude
 * answers. `history` is appended in place (full assistant content, thinking blocks included).
 */
export async function runAssistantTurn(
  history: Anthropic.Beta.BetaMessageParam[],
  userText: string,
  uiContext: string,
  execute: (name: string, input: unknown) => Promise<ToolOutcome>,
  onEvent: (e: ChatEvent) => void,
  signal?: AbortSignal,
) {
  history.push({ role: 'user', content: [{ type: 'text', text: `${userText}\n\n[Интерфейс: ${uiContext}]` }] })

  for (let step = 0; step < MAX_STEPS; step++) {
    const response = await claude.beta.messages.create(
      {
        model: MODEL,
        max_tokens: 16000,
        system: SYSTEM,
        tools: TOOLS,
        messages: history,
        output_config: { effort: 'medium' },
        cache_control: { type: 'ephemeral' },
        betas: [FALLBACK_BETA],
        fallbacks: 'default',
      },
      { signal },
    )
    history.push({ role: 'assistant', content: response.content as Anthropic.Beta.BetaContentBlockParam[] })

    for (const block of response.content) if (block.type === 'text' && block.text.trim()) onEvent({ kind: 'text', text: block.text })

    if (response.stop_reason === 'refusal') {
      onEvent({ kind: 'text', text: 'Запрос отклонён фильтрами безопасности модели. Переформулируйте его.' })
      return
    }
    if (response.stop_reason === 'max_tokens') {
      onEvent({ kind: 'text', text: 'Ответ оборвался: слишком длинный. Уточните запрос.' })
      return
    }
    if (response.stop_reason !== 'tool_use') return

    const results: Anthropic.Beta.BetaToolResultBlockParam[] = []
    for (const block of response.content) {
      if (block.type !== 'tool_use') continue
      try {
        const out = await execute(block.name, block.input)
        onEvent({ kind: 'tool', name: block.name, note: out.note })
        results.push({ type: 'tool_result', tool_use_id: block.id, content: JSON.stringify(out.data) })
      } catch (e) {
        const message = (e as Error).message
        onEvent({ kind: 'tool', name: block.name, note: message, error: true })
        results.push({ type: 'tool_result', tool_use_id: block.id, content: message, is_error: true })
      }
    }
    // All results of one reply go back in a single user message.
    history.push({ role: 'user', content: results })
  }
  onEvent({ kind: 'text', text: 'Остановился после 10 шагов. Уточните запрос.' })
}
