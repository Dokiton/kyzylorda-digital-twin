// Claude API proxy on Vercel; the key comes from the project's environment variables.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createAnthropicHandler } from '../server/anthropic.js'
import { subPath } from './_route.js'

const handler = createAnthropicHandler(process.env.ANTHROPIC_API_KEY ?? '')

export default function anthropic(req: IncomingMessage, res: ServerResponse) {
  subPath(req)
  return handler(req, res)
}
