import { useEffect, useMemo, useRef, useState } from 'react'
import { tone, type Daylight, type Theme } from './config'
import { InfraPanel, type InfraTab } from './components/InfraPanel'
import { Inspector } from './components/Inspector'
import { KpiBar } from './components/KpiBar'
import { LayerPanel } from './components/LayerPanel'
import { PRESETS, ScenarioPanel, type PresetId } from './components/ScenarioPanel'
import { Timeline } from './components/Timeline'
import { LodBadge } from './components/LodBadge'
import { loadCityData, loadEmergencyData, type CityData } from './data/loadCity'
import { EmergencyPanel, type EmergencyTool } from './components/EmergencyPanel'
import { INCIDENTS, simulateEmergency, streetAt, type EmergencyData, type IncidentKind, type Profile } from './sim/emergency'
import { PEAK_HOUR } from './lib/profiles'
import { buildDeckLayers, type FacadeGroup } from './map/deck/deckLayers'
import { BlockStore, LOD3_ZOOM, lodAt, type Block, type View } from './map/lod'
import { tripsFor } from './map/deck/infraLayers'
import { MapView, type CameraCommand, type CameraKind, type Focus, type LayerGroups } from './map/MapView'
import { DISTRICT_SITE, districtOutline, isDistrictHousing } from './sim/district'
import { BASELINE, createEngine, type Scenario } from './sim/engine'
import type { BuildingSource, ColorMode, Selection } from './types'

const RECALC_DELAY_MS = 250
const CENTRAL_BRIDGE: [number, number] = [65.4947, 44.8247]

// Where each preset sends the camera, and which tab and color mode tell its story.
const PRESET_VIEW: Record<PresetId, { focus: Omit<Focus, 'key'>; tab: InfraTab; mode?: ColorMode }> = {
  district: { focus: { center: DISTRICT_SITE, zoom: 14.6, pitch: 58, bearing: 20 }, tab: 'traffic', mode: 'type' },
  bridge: { focus: { center: CENTRAL_BRIDGE, zoom: 14.2, pitch: 55, bearing: -20 }, tab: 'traffic' },
  solar: { focus: { center: [65.505, 44.845], zoom: 14.6, pitch: 55, bearing: -20 }, tab: 'energy', mode: 'solar' },
  green: { focus: { center: [65.505, 44.84], zoom: 13.4, pitch: 45, bearing: -20 }, tab: 'water', mode: 'heat' },
}

export default function App() {
  const [data, setData] = useState<CityData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [theme, setTheme] = useState<Theme>('dark')
  const [daylight, setDaylight] = useState<Daylight>('day')
  const [mode, setMode] = useState<ColorMode>('height')
  const [source, setSource] = useState<BuildingSource>('twin')
  const [groups, setGroups] = useState<LayerGroups>({ zones: true, bridges: true, water: true, energy: true, traffic: true, heat: false })
  const [selection, setSelection] = useState<Selection>(null)
  const [online, setOnline] = useState(true)
  const [hour, setHour] = useState(PEAK_HOUR.traffic)
  const [leftTab, setLeftTab] = useState<'map' | 'whatif' | 'emergency'>('map')
  const [emData, setEmData] = useState<EmergencyData | null>(null)
  const [emTool, setEmTool] = useState<EmergencyTool>(null)
  const [emKind, setEmKind] = useState<IncidentKind>('fire')
  const [emRadius, setEmRadius] = useState(INCIDENTS.fire.radius)
  const [emProfile, setEmProfile] = useState<Profile>('walk')
  const [incidentAt, setIncidentAt] = useState<[number, number] | null>(null)
  const [blocked, setBlocked] = useState<Set<number>>(new Set())
  const [infraTab, setInfraTab] = useState<InfraTab>('traffic')
  const [draft, setDraft] = useState<Scenario>(BASELINE)
  const [scenario, setScenario] = useState<Scenario>(BASELINE)
  const [focus, setFocus] = useState<Focus | undefined>()
  const [view, setView] = useState<View | null>(null)
  const [camera, setCamera] = useState<CameraCommand | undefined>()
  const [areaMode, setAreaMode] = useState(false)
  const [blocks, setBlocks] = useState<Block[]>([])
  const blockStore = useMemo(() => new BlockStore(), [])
  const sideRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    loadCityData().then(setData, (e: Error) => setError(e.message))
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = tone(theme)
  }, [theme])

  // Sliders move freely; the city is recomputed once they settle.
  useEffect(() => {
    const id = setTimeout(() => setScenario(draft), RECALC_DELAY_MS)
    return () => clearTimeout(id)
  }, [draft])

  const engine = useMemo(() => data && createEngine(data), [data])
  const base = useMemo(() => engine?.(BASELINE).state, [engine])
  const evaluation = useMemo(() => engine?.(scenario), [engine, scenario])
  const twin = evaluation?.state

  const byId = useMemo(() => new Map(twin?.buildings.map((b) => [b.id, b])), [twin])

  // The inspector always shows the building as it is in the current scenario.
  const liveSelection = useMemo<Selection>(() => {
    if (selection?.kind !== 'building' || selection.source !== 'twin') return selection
    const b = byId.get(selection.building.id)
    return b ? { ...selection, building: b } : null
  }, [selection, byId])

  // LOD 3: exact footprints of the blocks around the camera, for facades with windows.
  useEffect(() => {
    if (!view || view.zoom < LOD3_ZOOM) return setBlocks([])
    let live = true
    blockStore.inView(view.bounds).then((b) => live && setBlocks(b), () => {})
    return () => {
      live = false
    }
  }, [view, blockStore])

  const lod3 = useMemo<FacadeGroup[]>(() => {
    const height = (id: number) => byId.get(id)?.height ?? 0
    const groups: FacadeGroup[] = blocks.map((b) => ({
      key: b.key,
      center: b.center,
      facades: b.footprints.map((f) => ({ ...f, height: height(f.id) })),
    }))
    const district = twin?.district ?? []
    if (district.length && view && view.zoom >= LOD3_ZOOM)
      groups.push({
        key: `district-${district.length}-${district[0].properties.c.join(',')}`,
        center: district[0].properties.c,
        facades: district.map((f) => ({ id: f.properties.id, ring: f.geometry.coordinates[0], height: height(f.properties.id) })),
      })
    return groups
  }, [blocks, byId, twin, view])

  useEffect(() => {
    if (selection) sideRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
  }, [selection])

  // The emergency module loads its street network the first time it is opened.
  useEffect(() => {
    if (leftTab === 'emergency' && !emData) loadEmergencyData().then(setEmData, (e: Error) => setError(e.message))
  }, [leftTab, emData])

  const emergency = useMemo(() => {
    if (!emData || !twin) return undefined
    const result = incidentAt
      ? simulateEmergency(emData, twin.buildings, { at: incidentAt, kind: emKind, radius: emRadius }, blocked, twin.traffic, hour)
      : undefined
    return { result, profile: emProfile, blockedPaths: [...blocked].map((i) => emData.net.edges[i].path), facilities: emData.facilities }
  }, [emData, twin, incidentAt, emKind, emRadius, blocked, hour, emProfile])
  const showEmergency = leftTab === 'emergency' || Boolean(incidentAt) || blocked.size > 0

  const onMapTool = (at: [number, number]) => {
    if (!emData) return
    if (emTool === 'incident') {
      setIncidentAt(at)
      setEmTool(null)
      return
    }
    const edge = streetAt(emData, at)
    if (edge < 0) return
    setBlocked((b) => {
      const next = new Set(b)
      if (!next.delete(edge)) next.add(edge)
      return next
    })
  }

  const trips = useMemo(
    () => (data && twin && groups.traffic ? tripsFor(twin.traffic, data.city, hour) : []),
    [data, twin, hour, groups.traffic],
  )

  const housing = useMemo(() => twin?.district.filter((f) => isDistrictHousing(f.properties.id)) ?? [], [twin])
  const site = useMemo(() => (housing.length ? districtOutline(housing) : undefined), [housing])
  const activeSource = online ? source : 'twin'
  const selectedId = liveSelection?.kind === 'city' ? liveSelection.feature.id : undefined
  const selectedEdge = liveSelection?.kind === 'road' ? liveSelection.edge : undefined
  const area = liveSelection?.kind === 'area' ? liveSelection.ring : undefined
  const deckLayers = useMemo(
    () =>
      data && twin &&
      buildDeckLayers({
        ...twin, lod3, city: data.city, trips, hour, theme, daylight, groups, source: activeSource,
        selectedId, selectedEdge, site, area, closure: scenario.closure, emergency: showEmergency ? emergency : undefined,
      }),
    [data, twin, lod3, trips, hour, theme, daylight, groups, activeSource, selectedId, selectedEdge, site, area, scenario.closure, emergency, showEmergency],
  )

  const changeTheme = (t: Theme) => {
    setTheme(t)
    if (t === 'satellite') setMode('realistic')
    else setDaylight('day')
  }

  const applyPreset = (id: PresetId) => {
    const view = PRESET_VIEW[id]
    setDraft(PRESETS.find((p) => p.id === id)!.scenario)
    setInfraTab(view.tab)
    if (view.mode && source === 'twin') setMode(view.mode)
    if (id === 'green') setGroups((g) => ({ ...g, heat: true }))
    setFocus({ ...view.focus, key: Date.now() })
  }

  if (error) return <Splash text={`Не удалось загрузить данные: ${error}`} />
  if (!data || !twin || !base || !evaluation) return <Splash text="Загрузка цифрового двойника Кызылорды…" />

  const scenarioActive = JSON.stringify(scenario) !== JSON.stringify(BASELINE)

  return (
    <div className="relative h-full w-full overflow-hidden">
      <MapView
        buildings={twin.buildings}
        district={twin.district}
        city={data.city}
        kpi={twin.kpi}
        theme={theme}
        daylight={daylight}
        mode={mode}
        source={activeSource}
        deckLayers={deckLayers ?? undefined}
        groups={groups}
        selection={liveSelection}
        focus={focus}
        camera={camera}
        areaMode={areaMode}
        onMapTool={leftTab === 'emergency' && emTool ? onMapTool : undefined}
        onSelect={(s) => {
          setSelection(s)
          if (s?.kind === 'area') setAreaMode(false)
        }}
        onOnlineChange={setOnline}
        onView={setView}
      />

      <header className="pointer-events-none absolute inset-x-0 top-0 flex flex-wrap items-start justify-between gap-3 p-3">
        <div className="panel pointer-events-auto px-4 py-2.5">
          <div className="text-xs uppercase tracking-wide text-[var(--ink-2)]">Digital Twin</div>
          <h1 className="text-lg font-semibold text-[var(--ink-1)]">Кызылорда</h1>
          <div className="mt-1 flex items-center gap-2 text-xs text-[var(--ink-2)]">
            <span className={online ? 'text-[#0aac23]' : 'text-[#fbb315]'} aria-hidden>
              {online ? '●' : '▲'}
            </span>
            {online ? (theme === 'satellite' ? 'Esri + OpenFreeMap онлайн' : 'OpenFreeMap онлайн') : 'Офлайн: локальные данные'}
          </div>
          <div className="mt-2 flex gap-1" role="radiogroup" aria-label="Тема карты">
            {THEMES.map(([t, label]) => (
              <button key={t} role="radio" aria-checked={theme === t} title={label} className={`chip ${theme === t ? 'chip--on' : ''}`} onClick={() => changeTheme(t)}>
                {label}
              </button>
            ))}
          </div>
          <div className="mt-1 flex gap-1" aria-label="Камера">
            {CAMERA.map(([kind, label, hint]) => (
              <button key={kind} title={hint} className="chip chip--sm" onClick={() => setCamera({ kind, key: Date.now() })}>
                {label}
              </button>
            ))}
            <button
              title="Выделить участок рамкой (или Shift + перетаскивание)"
              aria-pressed={areaMode}
              className={`chip chip--sm ${areaMode ? 'chip--on' : ''}`}
              onClick={() => setAreaMode(!areaMode)}
            >
              ▭ Участок
            </button>
          </div>
        </div>
        <div className="pointer-events-auto">
          <KpiBar kpi={twin.kpi} base={scenarioActive ? base.kpi : undefined} />
        </div>
      </header>

      <div className="absolute left-3 top-40 flex w-72 flex-col gap-2">
        <div className="panel grid grid-cols-3 gap-1 p-1.5" role="tablist" aria-label="Левая панель">
          {(
            [
              ['map', 'Слои'],
              ['whatif', scenarioActive ? 'Что если ●' : 'Что если'],
              ['emergency', incidentAt ? 'ЧС ●' : 'ЧС'],
            ] as const
          ).map(([t, label]) => (
            <button key={t} role="tab" aria-selected={leftTab === t} className={`chip ${leftTab === t ? 'chip--on' : ''}`} onClick={() => setLeftTab(t)}>
              {label}
            </button>
          ))}
        </div>
        <div className="panel max-h-[calc(100vh-18rem)] overflow-y-auto p-4">
          {leftTab === 'map' ? (
            <LayerPanel
              theme={theme}
              daylight={daylight}
              mode={mode}
              source={source}
              groups={groups}
              tilesAvailable={online}
              onMode={setMode}
              onDaylight={setDaylight}
              onSource={(s) => {
                setSource(s)
                setSelection(null)
              }}
              onGroups={setGroups}
            />
          ) : leftTab === 'emergency' ? (
            <EmergencyPanel
              loading={!emData}
              tool={emTool}
              kind={emKind}
              radius={emRadius}
              profile={emProfile}
              blocked={blocked.size}
              hour={hour}
              result={emergency?.result}
              facilities={emData?.facilities ?? []}
              onTool={setEmTool}
              onKind={(k) => {
                setEmKind(k)
                setEmRadius(INCIDENTS[k].radius)
              }}
              onRadius={setEmRadius}
              onProfile={setEmProfile}
              onClear={() => {
                setIncidentAt(null)
                setBlocked(new Set())
              }}
            />
          ) : (
            <ScenarioPanel
              draft={draft}
              pending={draft !== scenario}
              base={base}
              now={twin}
              recomputed={evaluation.recomputed}
              onChange={setDraft}
              onPreset={applyPreset}
            />
          )}
        </div>
      </div>

      <div ref={sideRef} className="absolute right-3 top-40 flex max-h-[calc(100vh-15rem)] w-80 flex-col gap-2 overflow-y-auto">
        <Inspector selection={liveSelection} byId={byId} kpi={twin.kpi} traffic={twin.traffic} energy={twin.energy} hour={hour} onClose={() => setSelection(null)} />
        <InfraPanel
          buildings={twin.buildings}
          tab={infraTab}
          onTab={setInfraTab}
          traffic={twin.traffic}
          energy={twin.energy}
          water={twin.water}
          hour={hour}
          theme={theme}
          onSelect={setSelection}
        />
      </div>

      {view && (
        <div className="absolute bottom-9 left-3">
          <LodBadge lod={lodAt(view.zoom)} zoom={view.zoom} blocks={blocks.length} cached={blockStore.cached} />
        </div>
      )}

      <div className="absolute bottom-3 left-1/2 -translate-x-1/2">
        <Timeline hour={hour} onHour={setHour} />
      </div>
    </div>
  )
}

const CAMERA: [CameraKind, string, string][] = [
  ['top', 'Сверху', 'Вид сверху, север вверху'],
  ['tilt', '3D', 'Наклонный 3D-вид'],
  ['street', 'С улицы', 'Вид с уровня улицы у выбранного здания'],
  ['orbit', 'Облёт', 'Облёт выбранного здания; любое движение мышью останавливает'],
]

const THEMES: [Theme, string][] = [
  ['light', '☀ Светлая'],
  ['dark', '☾ Тёмная'],
  ['satellite', '🛰 Спутник 3D'],
]

function Splash({ text }: { text: string }) {
  return <div className="flex h-full items-center justify-center text-sm text-[var(--ink-2)]">{text}</div>
}
