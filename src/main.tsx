import { StrictMode, Suspense, lazy, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { setWorkerUrl } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import './index.css'
import App from './App'

// AI City Planner is a separate page of the platform, loaded on first visit (#/planner).
const PlannerPage = lazy(() => import('./planner/PlannerPage'))

// Served untouched from public/ (copied by predev/prebuild): Vite's dev transform breaks the worker.
setWorkerUrl('/maplibre-gl-worker.mjs')

const isPlanner = () => location.hash.startsWith('#/planner')

function Root() {
  const [planner, setPlanner] = useState(isPlanner)
  useEffect(() => {
    const onHash = () => setPlanner(isPlanner())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])
  return planner ? (
    <Suspense fallback={<div className="flex h-full items-center justify-center text-sm text-[var(--ink-2)]">Загрузка AI City Planner…</div>}>
      <PlannerPage />
    </Suspense>
  ) : (
    <App />
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
)
