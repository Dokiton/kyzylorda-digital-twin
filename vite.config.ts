import { defineConfig, loadEnv, type Connect, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { plannerApi } from './server/planner'
import { alemProxy } from './server/alem'

/**
 * Server-side proxy to the Claude API. The browser talks to /api/anthropic with the Anthropic SDK;
 * the API key stays on the dev/preview server (ANTHROPIC_API_KEY in the environment or .env.local)
 * and is never sent to the page. Only the Messages endpoint is forwarded.
 */
function anthropicProxy(): Plugin {
  let key = ''
  const send = (res: Parameters<Connect.NextHandleFunction>[1], status: number, body: unknown) => {
    res.statusCode = status
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(body))
  }
  const fail = (type: string, message: string) => ({ type: 'error', error: { type, message } })

  const handler: Connect.NextHandleFunction = async (req, res) => {
    const url = req.url ?? '/'
    if (req.method === 'GET' && url === '/status') return send(res, 200, { configured: Boolean(key) })
    if (req.method !== 'POST' || !/^\/v1\/messages(\?|$)/.test(url)) return send(res, 404, fail('not_found_error', 'Only POST /v1/messages is proxied'))
    if (!key) return send(res, 401, fail('authentication_error', 'ANTHROPIC_API_KEY is not set on the server'))

    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const headers: Record<string, string> = { 'content-type': 'application/json', 'x-api-key': key }
    for (const h of ['anthropic-version', 'anthropic-beta']) {
      const v = req.headers[h]
      if (v) headers[h] = String(v)
    }
    try {
      const upstream = await fetch(`https://api.anthropic.com${url}`, { method: 'POST', headers, body: Buffer.concat(chunks) })
      res.statusCode = upstream.status
      for (const h of ['content-type', 'request-id', 'retry-after', 'x-should-retry']) {
        const v = upstream.headers.get(h)
        if (v) res.setHeader(h, v)
      }
      if (!upstream.body) return res.end()
      const reader = upstream.body.getReader()
      for (let r = await reader.read(); !r.done; r = await reader.read()) res.write(r.value)
      res.end()
    } catch (e) {
      send(res, 502, fail('api_error', `Claude API unreachable: ${(e as Error).message}`))
    }
  }

  return {
    name: 'anthropic-proxy',
    configResolved(config) {
      key = loadEnv(config.mode, config.root, '').ANTHROPIC_API_KEY ?? ''
    },
    configureServer(server) {
      server.middlewares.use('/api/anthropic', handler)
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/anthropic', handler)
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), anthropicProxy(), alemProxy(), plannerApi()],
  build: { chunkSizeWarningLimit: 3000 },
  // Saved AI City Planner projects are written while the server runs; they are data, not source.
  server: { watch: { ignored: ['**/data/planner/**'] } },
})
