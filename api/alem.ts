// Qwen (Alem Plus) proxy on Vercel; the key comes from the project's environment variables.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { alemConfig, createAlemHandler } from '../server/alem.js'
import { subPath } from './_route.js'

const handler = createAlemHandler(alemConfig(process.env))

export default function alem(req: IncomingMessage, res: ServerResponse) {
  subPath(req)
  return handler(req, res)
}
