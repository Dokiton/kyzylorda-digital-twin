// AI City Assistant on Qwen (Alem Plus, OpenAI-compatible chat completions with function calling).
// Same tools and system prompt as the Claude loop (assistant.ts); requests go through the server's
// /api/alem proxy, which adds the key and fixes the model.
import { SYSTEM, type ChatEvent } from './assistant'
import { TOOLS, type ToolOutcome } from './tools'

const PROXY = '/api/alem'
const MAX_STEPS = 10

export interface QwenMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | null
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[]
  tool_call_id?: string
}
interface QwenResponse {
  choices?: { message: QwenMessage; finish_reason: string }[]
  error?: { message?: string }
}

// Qwen reasons in its own hidden channel; this note keeps facts it tends to mix up anchored.
const QWEN_NOTE = `

Notes for this model: Kyzylorda stands on the Syr Darya river (not the Ili). Call tools with valid JSON arguments that match their schema. Never state a number that did not come from a tool result. Answer in the user's language (Russian or Kazakh).`

const FUNCTIONS = TOOLS.map((t) => ({ type: 'function' as const, function: { name: t.name, description: t.description, parameters: t.input_schema } }))

let status: Promise<{ configured: boolean; model: string }> | undefined
/** Whether the server has an Alem Plus key, and which model it serves. */
export function qwenStatus() {
  status ??= fetch(`${PROXY}/status`)
    .then((r) => (r.ok && (r.headers.get('content-type') ?? '').includes('json') ? r.json() : { configured: false, model: '' }))
    .catch(() => ({ configured: false, model: '' }))
  return status
}

async function complete(messages: QwenMessage[], signal?: AbortSignal): Promise<{ message: QwenMessage; finish: string }> {
  const res = await fetch(`${PROXY}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'system', content: SYSTEM + QWEN_NOTE }, ...messages], tools: FUNCTIONS, tool_choice: 'auto', max_tokens: 16000 }),
    signal,
  })
  const body = (await res.json().catch(() => ({}))) as QwenResponse
  if (!res.ok || !body.choices?.length) throw new Error(body.error?.message ? `Qwen (Alem Plus): ${body.error.message}` : `Qwen (Alem Plus): HTTP ${res.status}`)
  const { message, finish_reason } = body.choices[0]
  return { message, finish: finish_reason }
}

/** One user turn on Qwen. `history` is appended in place; reasoning text is not kept. */
export async function runQwenTurn(
  history: QwenMessage[],
  userText: string,
  uiContext: string,
  execute: (name: string, input: unknown) => Promise<ToolOutcome>,
  onEvent: (e: ChatEvent) => void,
  signal?: AbortSignal,
) {
  history.push({ role: 'user', content: `${userText}\n\n[Интерфейс: ${uiContext}]` })

  for (let step = 0; step < MAX_STEPS; step++) {
    const { message, finish } = await complete(history, signal)
    const calls = message.tool_calls ?? []
    history.push({ role: 'assistant', content: message.content ?? null, ...(calls.length ? { tool_calls: calls } : {}) })
    const text = message.content?.trim()
    if (text) onEvent({ kind: 'text', text })

    if (!calls.length) {
      if (finish === 'length') onEvent({ kind: 'text', text: 'Ответ оборвался: слишком длинный. Уточните запрос.' })
      else if (!text) onEvent({ kind: 'text', text: 'Модель не дала ответа. Переформулируйте запрос.' })
      return
    }
    for (const call of calls) {
      let content: string
      try {
        const input = call.function.arguments ? JSON.parse(call.function.arguments) : {}
        const out = await execute(call.function.name, input)
        onEvent({ kind: 'tool', name: call.function.name, note: out.note })
        content = JSON.stringify(out.data)
      } catch (e) {
        const message = e instanceof SyntaxError ? `Некорректные аргументы инструмента: ${e.message}` : (e as Error).message
        onEvent({ kind: 'tool', name: call.function.name, note: message, error: true })
        content = `Error: ${message}`
      }
      history.push({ role: 'tool', tool_call_id: call.id, content })
    }
  }
  onEvent({ kind: 'text', text: 'Остановился после 10 шагов. Уточните запрос.' })
}
