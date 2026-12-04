// vercel.json rewrites /api/<name>/<rest> to /api/<name>?__path=<rest>; the shared handlers expect
// the sub-path as req.url, exactly as the Vite middlewares see it.
import type { IncomingMessage } from 'node:http'

export function subPath(req: IncomingMessage) {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const rest = url.searchParams.get('__path') ?? ''
  url.searchParams.delete('__path')
  const query = url.searchParams.toString()
  req.url = `/${rest}${query ? `?${query}` : ''}`
}
