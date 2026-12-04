// AI City Planner API on Vercel: the same handler as the dev server, projects in a private Vercel Blob
// store, generation kept alive after the response with waitUntil (up to the function's maxDuration).
import type { IncomingMessage, ServerResponse } from 'node:http'
import { waitUntil } from '@vercel/functions'
import { alemConfig } from '../server/alem.js'
import { createPlannerHandler } from '../server/planner/handler.js'
import { blobStore } from '../server/planner/store.js'
import { subPath } from './_route.js'

const handler = createPlannerHandler({
  root: process.cwd(), // public/data is bundled with the function (vercel.json includeFiles)
  anthropicKey: process.env.ANTHROPIC_API_KEY ?? '',
  alem: alemConfig(process.env),
  store: blobStore(),
  background: (job) => waitUntil(job),
  budgetMs: 285_000, // maxDuration in vercel.json is 300 s
})

export default function planner(req: IncomingMessage, res: ServerResponse) {
  subPath(req)
  return handler(req, res)
}
