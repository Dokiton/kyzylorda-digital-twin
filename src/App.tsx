import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { tone, type Daylight, type Theme } from './config'
import { imageryDate } from './map/style'
import { InfraPanel, type InfraTab } from './components/InfraPanel'
import { Inspector } from './components/Inspector'
import { KpiBar } from './components/KpiBar'
import { LayerPanel } from './components/LayerPanel'
import { PRESETS, ScenarioPanel, type PresetId } from './components/ScenarioPanel'
import { Timeline } from './components/Timeline'
import { LodBadge } from './components/LodBadge'
import { AssistantPanel } from './components/AssistantPanel'
import type { TwinContext } from './ai/tools'
import { loadCityData, loadEmergencyData, type CityData } from './data/loadCity'
import { EmergencyPanel, type EmergencyTool } from './components/EmergencyPanel'
import { INCIDENTS, simulateEmergency, streetAt, type EmergencyData, type IncidentKind, type Profile } from './sim/emergency'
import { CLASS_LABEL, storeyLayout } from './lib/model'
import { hourLabel } from './lib/profiles'
import { PEAK_HOUR } from './lib/profiles'
import { buildDeckLayers, type FacadeGroup } from './map/deck/deckLayers'
import { BlockStore, LOD3_ZOOM, lodAt, type Block, type View } from './map/lod'
import { tripsFor } from './map/deck/infraLayers'
import { MapView, type CameraCommand, type CameraKind, type Focus, type LayerGroups } from './map/MapView'
import { DISTRICT_SITE, districtOutline, isDistrictHousing } from './sim/district'
import { BASELINE, createEngine, type Scenario } from './sim/engine'
import type { Building, BuildingSource, ColorMode, Selection } from './types'
import { loadReconstructions, saveReconstructions, withReconstructions, type Reconstruction } from './ai/reconstruct'
import { roofsFor } from './map/deck/roofs'
import { LANDMARKS, withLandmarks } from './data/landmarks'
import { schoolsOf, withSchools } from './data/schools'
import { schoolDetails } from './map/deck/schools'
import { detailed, roofed, type DetailGroup } from './map/deck/details'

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
  const [loaded, setLoaded] = useState<CityData | null>(null)
  const [recon, setRecon] = useState<Record<number, Reconstruction>>(loadReconstructions)
  const [error, setError] = useState<string | null>(null)
  const [theme, setTheme] = useState<Theme>('dark')
  const [daylight, setDaylight] = useState<Daylight>('day')
  const [mode, setMode] = useState<ColorMode>('height')
  const [source, setSource] = useState<BuildingSource>('twin')
  const [groups, setGroups] = useState<LayerGroups>({ zones: true, bridges: true, water: true, energy: true, traffic: true, heat: false })
  const [selection, setSelection] = useState<Selection>(null)
  const [online, setOnline] = useState(true)
  const [hour, setHour] = useState(PEAK_HOUR.traffic)
  const [leftTab, setLeftTab] = useState<LeftTab>('map')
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
  const [imagery, setImagery] = useState<string>()
  const [camera, setCamera] = useState<CameraCommand | undefined>()
  const [areaMode, setAreaMode] = useState(false)
  const [blocks, setBlocks] = useState<Block[]>([])
  const blockStore = useMemo(() => new BlockStore(), [])
  // Live values for the AI assistant's tools, which run outside React's render cycle.
  const live = useRef({ draft, selection, hour, emData, blocked })
  live.current = { draft, selection, hour, emData, blocked }
  const sideRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    loadCityData().then(setLoaded, (e: Error) => setError(e.message))
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = tone(theme)
  }, [theme])

  // Sliders move freely; the city is recomputed once they settle.
  useEffect(() => {
    const id = setTimeout(() => setScenario(draft), RECALC_DELAY_MS)
    return () => clearTimeout(id)
  }, [draft])

  // Buildings rebuilt from photos replace their OSM shape in every model of the twin.
  const withLm = useMemo(() => loaded && withSchools(withLandmarks(loaded)), [loaded])
  const data = useMemo(() => withLm && withReconstructions(withLm, recon), [withLm, recon])
  useEffect(() => saveReconstructions(recon), [recon])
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

  const { lod3, detail } = useMemo(() => {
    const facade = (id: number, ring: number[][]) => {
      const b = byId.get(id)
      return { id, ring, height: b?.height ?? 0, ...(b && storeyLayout(b)) }
    }
    const lod3: FacadeGroup[] = blocks.map((b) => ({ key: b.key, center: b.center, facades: b.footprints.map((f) => facade(f.id, f.ring)) }))
    // Pitched roofs and apartment facade detail, one mesh per block.
    const detail: DetailGroup[] = blocks.map((b) => ({
      key: b.key,
      center: b.center,
      items: b.footprints.flatMap((f) => {
        const bld = byId.get(f.id)
        return bld && (roofed(bld) || detailed(bld)) ? [{ ring: f.ring, b: bld }] : []
      }),
    }))
    // Scenario buildings get window facades; landmarks not in OSM have their own facade parts.
    const district = (twin?.district ?? []).filter((f) => !f.properties.lm)
    if (district.length && view && view.zoom >= LOD3_ZOOM) {
      const key = `district-${district.length}-${district[0].properties.c.join(',')}`
      const center = district[0].properties.c
      lod3.push({ key, center, facades: district.map((f) => facade(f.properties.id, f.geometry.coordinates[0])) })
      detail.push({
        key, center,
        items: district.flatMap((f) => {
          const bld = byId.get(f.properties.id)
          return bld && detailed(bld) ? [{ ring: f.geometry.coordinates[0], b: bld }] : []
        }),
      })
    }
    return { lod3, detail }
  }, [blocks, byId, twin, view])

  useEffect(() => {
    if (selection) sideRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
  }, [selection])

  // Satellite view: show when the image under the camera was taken (Esri imagery is not live).
  useEffect(() => {
    if (theme !== 'satellite' || !view) return setImagery(undefined)
    let live = true
    const [w, s, e, n] = view.bounds
    imageryDate([(w + e) / 2, (s + n) / 2]).then((d) => live && setImagery(d), () => live && setImagery(undefined))
    return () => {
      live = false
    }
  }, [theme, view])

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
  const roofs = useMemo(() => roofsFor(recon, byId), [recon, byId])
  // Schools: exact footprints come from the LOD 3 blocks, fetched once for all schools.
  const [schoolRings, setSchoolRings] = useState<Map<number, [number, number][]>>(new Map())
  useEffect(() => {
    if (!withLm) return
    let live = true
    const list = schoolsOf(withLm.buildings)
    Promise.all(list.map((b) => blockStore.footprint(b.id, b.c).then((r) => [b.id, r] as const, () => [b.id, undefined] as const))).then((rs) => {
      if (live) setSchoolRings(new Map(rs.filter((r): r is readonly [number, [number, number][]] => Boolean(r[1])).map(([id, r]) => [id, r])))
    })
    return () => {
      live = false
    }
  }, [withLm, blockStore])
  const schools = useMemo(
    () => (twin ? schoolDetails(schoolsOf(twin.stock), schoolRings, twin.traffic.nodes) : undefined),
    // Recomputed when footprints arrive or school heights change, not on every scenario step.
    [schoolRings, data],
  )
  const footprint = useCallback((b: Building) => blockStore.footprint(b.id, b.c), [blockStore])
  const activeSource = online ? source : 'twin'
  const selectedId = liveSelection?.kind === 'city' ? liveSelection.feature.id : undefined
  const selectedEdge = liveSelection?.kind === 'road' ? liveSelection.edge : undefined
  const selectedBuilding = liveSelection?.kind === 'building' ? liveSelection.building.id : undefined
  const area = liveSelection?.kind === 'area' ? liveSelection.ring : undefined
  const deckLayers = useMemo(
    () =>
      data && twin &&
      buildDeckLayers({
        ...twin, lod3, detail, mode, city: data.city, trips, hour, theme, daylight, groups, source: activeSource,
        selectedId, selectedEdge, site, area, closure: scenario.closure, emergency: showEmergency ? emergency : undefined, roofs, selectedBuilding, schools,
      }),
    [data, twin, lod3, detail, mode, trips, hour, theme, daylight, groups, activeSource, selectedId, selectedEdge, site, area, scenario.closure, emergency, showEmergency, roofs, selectedBuilding, schools],
  )

  const assistantCtx = useMemo<TwinContext | undefined>(() => {
    if (!data || !engine) return undefined
    return {
      data,
      evaluate: (s) => engine(s).state,
      getScenario: () => live.current.draft,
      setScenario: (s) => {
        live.current.draft = s
        setDraft(s)
        setScenario(s)
      },
      getSelection: () => live.current.selection,
      select: (s) => {
        live.current.selection = s
        setSelection(s)
      },
      getHour: () => live.current.hour,
      setHour,
      setMode: (m) => source === 'twin' && setMode(m),
      setInfraTab,
      setLeftTab: () => {}, // the chat stays open; the panels it changes are on the right
      focus: (center, zoom) => setFocus({ center, zoom, pitch: 55, bearing: -20, key: Date.now() }),
      runIncident: async (kind, at, radius) => {
        const em = live.current.emData ?? (await loadEmergencyData())
        if (!live.current.emData) setEmData(em)
        const state = engine(live.current.draft).state
        setEmKind(kind)
        setEmRadius(radius)
        setIncidentAt(at)
        return simulateEmergency(em, state.buildings, { at, kind, radius }, live.current.blocked, state.traffic, live.current.hour)
      },
    }
  }, [data, engine, source])

  const assistantUi = useCallback(() => {
    const s = live.current.selection
    const sel =
      s?.kind === 'building' ? `выбрано здание «${s.building.nm ?? CLASS_LABEL[s.building.cls]}», ${s.building.floors} эт.`
      : s?.kind === 'area' ? `выделен участок, зданий: ${s.ids.length}`
      : s?.kind === 'city' ? `выбран объект «${s.feature.name}»`
      : s?.kind === 'road' ? 'выбрана улица'
      : 'на карте ничего не выбрано'
    return `${sel}; время на карте ${hourLabel(live.current.hour)}`
  }, [])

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
          <div className="flex items-center justify-between gap-3">
            <div className="text-xs uppercase tracking-wide text-[var(--ink-2)]">Digital Twin</div>
            <a href="#/planner" className="chip chip--sm" title="Проектирование новых районов с помощью AI">
              ✦ AI City Planner
            </a>
          </div>
          <h1 className="text-lg font-semibold text-[var(--ink-1)]">Кызылорда</h1>
          <div className="mt-1 flex items-center gap-2 text-xs text-[var(--ink-2)]">
            <span className={online ? 'text-[#0aac23]' : 'text-[#fbb315]'} aria-hidden>
              {online ? '●' : '▲'}
            </span>
            {online ? (theme === 'satellite' ? `Esri + OpenFreeMap онлайн${imagery ? ` · снимок от ${imagery}` : ''}` : 'OpenFreeMap онлайн') : 'Офлайн: локальные данные'}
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

      <div className={`absolute left-3 top-40 flex flex-col gap-2 ${leftTab === 'ai' ? 'w-96' : 'w-72'}`}>
        <div className="panel grid grid-cols-4 gap-1 p-1.5" role="tablist" aria-label="Левая панель">
          {(
            [
              ['map', 'Слои'],
              ['whatif', scenarioActive ? 'Что если ●' : 'Что если'],
              ['emergency', incidentAt ? 'ЧС ●' : 'ЧС'],
              ['ai', '✦ ИИ'],
            ] as const
          ).map(([t, label]) => (
            <button key={t} role="tab" aria-selected={leftTab === t} className={`chip ${leftTab === t ? 'chip--on' : ''}`} onClick={() => setLeftTab(t)}>
              {label}
            </button>
          ))}
        </div>
        <div className="panel max-h-[calc(100vh-19.5rem)] overflow-y-auto p-4">
          {leftTab === 'ai' && assistantCtx ? (
            <AssistantPanel ctx={assistantCtx} uiContext={assistantUi} />
          ) : leftTab === 'map' ? (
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
          ) : null}
          {leftTab === 'map' && (
            <section className="mt-4">
              <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-[var(--ink-2)]">Достопримечательности в 3D</h3>
              <div className="flex flex-col gap-1">
                {LANDMARKS.map((l) => (
                  <button
                    key={l.id}
                    className="chip text-left"
                    title={l.address}
                    onClick={() => {
                      const b = byId.get(l.id)
                      if (b) setSelection({ kind: 'building', building: b, source: 'twin' })
                      setSource('twin')
                      setFocus({ center: l.center, zoom: 17.2, pitch: 62, bearing: l.angle > 0 ? -30 : 30, key: Date.now() })
                    }}
                  >
                    {l.name}
                    <span className="block text-[10px] text-[var(--ink-2)]">{l.address}</span>
                  </button>
                ))}
              </div>
            </section>
          )}
          {leftTab === 'map' || leftTab === 'ai' ? null : leftTab === 'emergency' ? (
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
        <Inspector
          selection={liveSelection}
          byId={byId}
          kpi={twin.kpi}
          traffic={twin.traffic}
          energy={twin.energy}
          hour={hour}
          onClose={() => setSelection(null)}
          recon={recon}
          footprint={footprint}
          onReconstruct={(r) => setRecon((all) => ({ ...all, [r.id]: r }))}
          onRemoveReconstruction={(id) =>
            setRecon((all) => {
              const { [id]: _, ...rest } = all
              return rest
            })
          }
        />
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

type LeftTab = 'map' | 'whatif' | 'emergency' | 'ai'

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
