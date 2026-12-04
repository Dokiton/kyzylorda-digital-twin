// Where AI City Planner projects live: JSON files on disk for the local dev/preview server,
// private Vercel Blob objects on Vercel (no persistent disk there).
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Project } from '../../src/planner/types.js'

export interface ProjectStore {
  load(id: string): Promise<Project | undefined>
  save(p: Project): Promise<void>
  remove(id: string): Promise<void>
  all(): Promise<Project[]>
}

/** Files in data/planner/projects. Served from memory; writes to one file are chained, and a rename
 *  blocked by a reader (Windows) is retried. */
export function fileStore(dir: string): ProjectStore {
  const file = (id: string) => path.join(dir, `${id}.json`)
  const cache = new Map<string, Project>()
  const writing = new Map<string, Promise<void>>()

  async function persist(p: Project) {
    await mkdir(dir, { recursive: true })
    const tmp = `${file(p.id)}.tmp`
    await writeFile(tmp, JSON.stringify(p))
    for (let attempt = 0; ; attempt++) {
      try {
        return await rename(tmp, file(p.id))
      } catch (e) {
        if (attempt >= 8 || !['EPERM', 'EBUSY', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e
        await new Promise((r) => setTimeout(r, 50 * (attempt + 1)))
      }
    }
  }
  const load = async (id: string) => {
    const hit = cache.get(id)
    if (hit) return hit
    try {
      const p = JSON.parse(await readFile(file(id), 'utf8')) as Project
      cache.set(id, p)
      return p
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw e
    }
  }
  return {
    load,
    async save(p) {
      cache.set(p.id, p)
      const snapshot = structuredClone(p)
      const next = (writing.get(p.id) ?? Promise.resolve()).catch(() => {}).then(() => (cache.has(p.id) ? persist(snapshot) : undefined))
      writing.set(p.id, next)
      await next
    },
    async remove(id) {
      cache.delete(id)
      await writing.get(id)?.catch(() => {})
      await rm(file(id), { force: true })
    },
    async all() {
      await mkdir(dir, { recursive: true })
      const names = (await readdir(dir)).filter((n) => n.endsWith('.json'))
      const all = await Promise.all(names.map((n) => load(n.slice(0, -5)).catch(() => undefined)))
      return all.filter((p): p is Project => Boolean(p))
    },
  }
}

const PREFIX = 'planner/projects/'

/** Private Vercel Blob objects (BLOB_READ_WRITE_TOKEN from the connected store). Reads bypass the
 *  CDN cache so polling sees each saved stage. */
export function blobStore(): ProjectStore {
  const writing = new Map<string, Promise<unknown>>()
  const sdk = import('@vercel/blob')
  const read = async (pathname: string) => {
    const { get } = await sdk
    const r = await get(pathname, { access: 'private', useCache: false })
    if (!r) return undefined
    return JSON.parse(await new Response(r.stream).text()) as Project
  }
  return {
    load: (id) => read(`${PREFIX}${id}.json`),
    async save(p) {
      const { put } = await sdk
      const body = JSON.stringify(p)
      const next = (writing.get(p.id) ?? Promise.resolve())
        .catch(() => {})
        .then(() => put(`${PREFIX}${p.id}.json`, body, { access: 'private', addRandomSuffix: false, allowOverwrite: true, contentType: 'application/json', cacheControlMaxAge: 60 }))
      writing.set(p.id, next)
      await next
    },
    async remove(id) {
      const { del } = await sdk
      await writing.get(id)?.catch(() => {})
      await del(`${PREFIX}${id}.json`)
    },
    async all() {
      const { list } = await sdk
      const { blobs } = await list({ prefix: PREFIX, limit: 200 })
      const latest = blobs.sort((a, b) => +b.uploadedAt - +a.uploadedAt).slice(0, 50)
      const all = await Promise.all(latest.map((b) => read(b.pathname).catch(() => undefined)))
      return all.filter((p): p is Project => Boolean(p))
    },
  }
}
