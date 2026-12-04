// Claude API client for the browser. Requests go to the dev/preview server's /api/anthropic proxy
// (see vite.config.ts), which adds the API key; the page never sees it.
import Anthropic from '@anthropic-ai/sdk'

export const MODEL = 'claude-opus-5-5'
// If a request is declined by a safety classifier, the API re-runs it on a fallback model.
export const FALLBACK_BETA = 'server-side-fallback-2026-07-01'

const PROXY = '/api/anthropic'

export const claude = new Anthropic({
  apiKey: 'set-on-server', // replaced by the proxy
  baseURL: `${location.origin}${PROXY}`,
  dangerouslyAllowBrowser: true, // safe here: the real key is added server-side
  maxRetries: 1,
})

let status: Promise<boolean> | undefined
/** Whether the server has an API key. Without one the assistant runs its offline command parser. */
export function aiAvailable(): Promise<boolean> {
  status ??= fetch(`${PROXY}/status`)
    .then((r) => (r.ok ? (r.json() as Promise<{ configured: boolean }>) : { configured: false }))
    .then((s) => s.configured)
    .catch(() => false)
  return status
}

/** A short Russian explanation of a failed request. */
export function describeError(e: unknown): string {
  if (e instanceof Anthropic.AuthenticationError) return 'Ключ Claude API не задан или неверен (ANTHROPIC_API_KEY в .env.local).'
  if (e instanceof Anthropic.RateLimitError) return 'Превышен лимит запросов к Claude API, попробуйте через минуту.'
  if (e instanceof Anthropic.BadRequestError) return `Запрос отклонён API: ${e.message}`
  if (e instanceof Anthropic.APIConnectionError) return 'Нет связи с Claude API.'
  if (e instanceof Anthropic.APIError) return `Ошибка Claude API ${e.status ?? ''}: ${e.message}`
  return (e as Error)?.message ?? String(e)
}
