// Browser side of the planner API (server/planner/index.ts). No keys here: the server holds them.
import type { Project, ProjectSummary } from './types'

const BASE = '/api/planner'

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, { ...init, headers: { 'content-type': 'application/json', ...init?.headers } })
  const type = res.headers.get('content-type') ?? ''
  // A static host without the planner server answers with index.html.
  if (!type.includes('application/json')) throw new Error('Сервер AI City Planner недоступен: запустите проект через npm run dev или npm run preview.')
  const body = (await res.json()) as T & { error?: string }
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`)
  return body
}

export const plannerApi = {
  status: () => call<{ ai: boolean; model: string }>('/status'),
  list: () => call<ProjectSummary[]>('/projects'),
  get: (id: string) => call<Project>(`/projects/${id}`),
  create: (prompt: string) => call<Project>('/projects', { method: 'POST', body: JSON.stringify({ prompt }) }),
  remove: (id: string) => call<{ ok: true }>(`/projects/${id}`, { method: 'DELETE' }),
  setRates: (id: string, rateOverrides: Record<string, number>) => call<Project>(`/projects/${id}`, { method: 'PATCH', body: JSON.stringify({ rateOverrides }) }),
}
