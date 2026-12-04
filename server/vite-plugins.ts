// The project's server API mounted on the Vite dev/preview servers. On Vercel the same handlers run
// as functions in api/ — they must not import vite, so the plugins live here.
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { loadEnv, type Plugin } from 'vite'
import { alemConfig, createAlemHandler } from './alem.js'
import { createAnthropicHandler } from './anthropic.js'
import { createPlannerHandler } from './planner/handler.js'
import { fileStore } from './planner/store.js'

type Handler = (req: IncomingMessage, res: ServerResponse) => unknown

function mount(name: string, prefix: string, create: (env: Record<string, string>, root: string) => Handler): Plugin {
  let handler: Handler | undefined
  const use = (server: { middlewares: { use: (p: string, h: Handler) => unknown } }) => {
    if (handler) server.middlewares.use(prefix, handler)
  }
  return {
    name,
    configResolved(config) {
      handler = create(loadEnv(config.mode, config.root, ''), config.root)
    },
    configureServer: use,
    configurePreviewServer: use,
  }
}

/** Claude API proxy: the key stays on the server (ANTHROPIC_API_KEY in .env.local). */
export const anthropicProxy = () => mount('anthropic-proxy', '/api/anthropic', (env) => createAnthropicHandler(env.ANTHROPIC_API_KEY ?? ''))

/** Qwen on Alem Plus proxy (ALEM_API_KEY in .env.local). */
export const alemProxy = () => mount('alem-proxy', '/api/alem', (env) => createAlemHandler(alemConfig(env)))

/** AI City Planner API; projects are JSON files in data/planner/projects. */
export const plannerApi = () =>
  mount('ai-city-planner-api', '/api/planner', (env, root) =>
    createPlannerHandler({
      root,
      anthropicKey: env.ANTHROPIC_API_KEY ?? '',
      alem: alemConfig(env),
      store: fileStore(path.join(root, 'data/planner/projects')),
      background: () => {}, // the dev server process stays alive while the job runs
    }),
  )
