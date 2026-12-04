// Alem Plus (alem.ai) — OpenAI-compatible LLM API hosting Qwen (model qwen3-8 for this project's key).
// The key lives only on the server (ALEM_API_KEY in .env.local). The browser reaches the model through
// /api/alem (same pattern as the /api/anthropic proxy); the planner calls it directly from the server.
import type { Connect, Plugin } from 'vite'
import { loadEnv } from 'vite'

export interface AlemConfig {
  key: string
  baseUrl: string
  model: string
}

export function alemConfig(mode: string, root: string): AlemConfig {
  const env = loadEnv(mode, root, '')
  return { key: env.ALEM_API_KEY ?? '', baseUrl: (env.ALEM_BASE_URL || 'https://llm.alem.ai/v1').replace(/\/$/, ''), model: env.ALEM_MODEL || 'qwen3-8' }
}

/** Minimal OpenAI chat-completions shapes used with Alem Plus. */
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | null
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[]
  tool_call_id?: string
}
export interface ChatResponse {
  choices: { message: ChatMessage & { reasoning_content?: string }; finish_reason: string }[]
  usage?: { prompt_tokens: number; completion_tokens: number }
}

export async function alemChat(cfg: AlemConfig, body: Record<string, unknown>, signal?: AbortSignal): Promise<ChatResponse> {
  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${cfg.key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: cfg.model, ...body }),
    signal: signal ?? AbortSignal.timeout(300_000),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`Alem Plus ${res.status}: ${text.slice(0, 300)}`)
  return JSON.parse(text) as ChatResponse
}

/** Browser → /api/alem/chat/completions → Alem Plus, with the key added here. */
export function alemProxy(): Plugin {
  let cfg: AlemConfig = { key: '', baseUrl: '', model: '' }
  const send = (res: Parameters<Connect.NextHandleFunction>[1], status: number, body: unknown) => {
    res.statusCode = status
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(body))
  }
  const handler: Connect.NextHandleFunction = async (req, res) => {
    const url = (req.url ?? '/').split('?')[0]
    if (req.method === 'GET' && url === '/status') return send(res, 200, { configured: Boolean(cfg.key), model: cfg.model })
    if (req.method !== 'POST' || url !== '/chat/completions') return send(res, 404, { error: { message: 'Only POST /chat/completions is proxied' } })
    if (!cfg.key) return send(res, 401, { error: { message: 'ALEM_API_KEY is not set on the server' } })
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    let body: Record<string, unknown>
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      return send(res, 400, { error: { message: 'Invalid JSON' } })
    }
    // The model is fixed by the server; streaming is not proxied.
    const { model: _m, stream: _s, ...rest } = body
    try {
      const upstream = await fetch(`${cfg.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${cfg.key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ ...rest, model: cfg.model }),
        signal: AbortSignal.timeout(300_000),
      })
      res.statusCode = upstream.status
      res.setHeader('content-type', upstream.headers.get('content-type') ?? 'application/json')
      res.end(Buffer.from(await upstream.arrayBuffer()))
    } catch (e) {
      send(res, 502, { error: { message: `Alem Plus unreachable: ${(e as Error).message}` } })
    }
  }
  return {
    name: 'alem-proxy',
    configResolved(config) {
      cfg = alemConfig(config.mode, config.root)
    },
    configureServer(server) {
      server.middlewares.use('/api/alem', handler)
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/alem', handler)
    },
  }
}
