import { useEffect, useMemo, useRef, useState } from 'react'
import type Anthropic from '@anthropic-ai/sdk'
import { runAssistantTurn, type ChatEvent } from '../ai/assistant'
import { aiAvailable, describeError } from '../ai/claude'
import { parseOffline, summarize } from '../ai/offline'
import { qwenStatus, runQwenTurn, type QwenMessage } from '../ai/qwen'
import { createExecutor, type TwinContext } from '../ai/tools'

type Line = { role: 'user' | 'assistant' | 'tool'; text: string; error?: boolean }

const EXAMPLES = [
  'Что будет, если в этом районе построить ЖК на 500 квартир?',
  'Покажи все здания выше пяти этажей',
  'Что будет, если перекрыть центральный мост?',
  'Покажи участки с транспортной перегрузкой утром',
  'Добавь виртуальную школу на Левом берегу',
  'Сравни ситуацию до и после',
  'Сол жағалауда 800 пәтерлік тұрғын үй салсақ не болады?',
]

interface Props {
  ctx: TwinContext
  /** One line about what the user sees: selection, hour, active tab. */
  uiContext: () => string
}

export function AssistantPanel({ ctx, uiContext }: Props) {
  const [lines, setLines] = useState<Line[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  // Which model answers: Qwen on Alem Plus if the server has its key, else Claude, else the offline parser.
  const [provider, setProvider] = useState<{ kind: 'qwen' | 'claude' | 'offline'; label: string } | null>(null)
  const online = provider === null ? null : provider.kind !== 'offline'
  const history = useRef<Anthropic.Beta.BetaMessageParam[]>([])
  const qwenHistory = useRef<QwenMessage[]>([])
  const abort = useRef<AbortController | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const ctxRef = useRef(ctx)
  ctxRef.current = ctx
  // Tools read the context through a ref, so they always see the app's latest state.
  const execute = useMemo(() => {
    const live: TwinContext = new Proxy({} as TwinContext, { get: (_, k) => ctxRef.current[k as keyof TwinContext] })
    return createExecutor(live)
  }, [])

  useEffect(() => {
    Promise.all([qwenStatus(), aiAvailable()]).then(([q, c]) =>
      setProvider(q.configured ? { kind: 'qwen', label: `${q.model} · Alem Plus` } : c ? { kind: 'claude', label: 'Claude Opus 5.5' } : { kind: 'offline', label: 'офлайн-режим' }),
    )
  }, [])
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' })
  }, [lines])

  const push = (l: Line) => setLines((ls) => [...ls, l])

  async function send(text: string) {
    const q = text.trim()
    if (!q || busy) return
    setInput('')
    push({ role: 'user', text: q })
    setBusy(true)
    try {
      if (online) {
        const qwen = provider?.kind === 'qwen'
        const hist = qwen ? qwenHistory.current : history.current
        const mark = hist.length
        abort.current = new AbortController()
        const onEvent = (e: ChatEvent) => push(e.kind === 'text' ? { role: 'assistant', text: e.text } : { role: 'tool', text: e.note, error: e.error })
        try {
          if (qwen) await runQwenTurn(qwenHistory.current, q, uiContext(), execute, onEvent, abort.current.signal)
          else await runAssistantTurn(history.current, q, uiContext(), execute, onEvent, abort.current.signal)
        } catch (e) {
          hist.length = mark // drop the unfinished turn so the conversation stays valid
          if ((e as Error).name !== 'AbortError' && !String((e as Error).message).includes('aborted')) push({ role: 'assistant', text: qwen ? (e as Error).message : describeError(e), error: true })
        }
      } else {
        const calls = parseOffline(q, Boolean(ctx.getSelection()))
        if (!calls.length) {
          push({ role: 'assistant', text: 'Офлайн-режим понимает только типовые команды (примеры ниже). Для свободных вопросов нужен ключ Alem Plus (Qwen) или Claude API.' })
        }
        for (const c of calls) {
          try {
            const out = await execute(c.name, c.input)
            push({ role: 'assistant', text: summarize(c.name, out) })
          } catch (e) {
            push({ role: 'tool', text: (e as Error).message, error: true })
          }
        }
      }
    } finally {
      setBusy(false)
      abort.current = null
    }
  }

  return (
    <div className="flex h-[calc(100vh-20rem)] min-h-72 flex-col">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--ink-2)]">AI City Assistant</h3>
        <span className="text-[11px] text-[var(--ink-2)]" title={online ? 'Запросы обрабатывает модель через серверный прокси; ключ остаётся на сервере' : 'Ни ALEM_API_KEY, ни ANTHROPIC_API_KEY не заданы: работает разбор типовых команд'}>
          {provider === null ? '…' : `${online ? '●' : '▲'} ${provider.label}`}
        </span>
      </div>

      <div ref={listRef} className="flex-1 space-y-2 overflow-y-auto pr-1 text-sm" aria-live="polite">
        {!lines.length && (
          <p className="text-xs text-[var(--ink-2)]">
            Спросите о городе обычным языком, на русском или казахском. Ассистент сам вызывает функции двойника: строит объекты, перекрывает мосты, подсвечивает здания и считает последствия.
            {online === false && ' Сейчас ключ модели не задан — работают только типовые команды.'}
          </p>
        )}
        {lines.map((l, i) =>
          l.role === 'tool' ? (
            <div key={i} className={`text-xs ${l.error ? 'text-[var(--bad-ink)]' : 'text-[var(--ink-2)]'}`}>
              {l.error ? '⚠ ' : '⚙ '}
              {l.text}
            </div>
          ) : (
            <div
              key={i}
              className={`whitespace-pre-wrap rounded-lg px-2.5 py-1.5 ${l.role === 'user' ? 'ml-6 bg-[var(--accent)] text-white' : `mr-2 bg-[var(--hover)] ${l.error ? 'text-[var(--bad-ink)]' : 'text-[var(--ink-1)]'}`}`}
            >
              {l.text}
            </div>
          ),
        )}
        {busy && <div className="text-xs text-[var(--ink-2)]">Считаю…</div>}
      </div>

      <div className="mt-2 flex flex-wrap gap-1">
        {EXAMPLES.slice(0, lines.length ? 3 : EXAMPLES.length).map((e) => (
          <button key={e} className="chip chip--sm text-left" disabled={busy} onClick={() => send(e)}>
            {e}
          </button>
        ))}
      </div>

      <form
        className="mt-2 flex gap-1"
        onSubmit={(e) => {
          e.preventDefault()
          send(input)
        }}
      >
        <textarea
          value={input}
          rows={2}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              send(input)
            }
          }}
          placeholder="Что будет, если…"
          aria-label="Запрос к ассистенту"
          className="flex-1 resize-none rounded-md border border-[var(--ring)] bg-transparent px-2 py-1 text-sm text-[var(--ink-1)] outline-none focus:border-[var(--accent)]"
        />
        {busy && abort.current ? (
          <button type="button" className="chip" onClick={() => abort.current?.abort()}>
            Стоп
          </button>
        ) : (
          <button type="submit" className="chip chip--on" disabled={busy || !input.trim()}>
            ➤
          </button>
        )}
      </form>
    </div>
  )
}
