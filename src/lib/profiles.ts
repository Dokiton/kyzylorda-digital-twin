// Typical July weekday in Kyzylorda, by local hour (UTC+5). Calibration assumptions for the demo.

/** Road traffic relative to the evening peak hour (18:00), which the assignment is solved for. */
export const TRAFFIC = [
  0.08, 0.05, 0.04, 0.04, 0.06, 0.15, 0.4, 0.8, 0.95, 0.72, 0.6, 0.62,
  0.66, 0.64, 0.62, 0.66, 0.76, 0.92, 1, 0.86, 0.62, 0.42, 0.25, 0.14,
]

/** City electric demand relative to its evening peak (20:00, air conditioning + lighting). */
export const LOAD = [
  0.52, 0.47, 0.44, 0.43, 0.44, 0.5, 0.6, 0.7, 0.74, 0.77, 0.8, 0.83,
  0.86, 0.87, 0.86, 0.85, 0.85, 0.87, 0.92, 0.98, 1, 0.95, 0.82, 0.66,
]

/** Rooftop PV output as a share of installed kWp: clear sky, solar noon ≈ 12:45, heat derating. */
export const SOLAR = [
  0, 0, 0, 0, 0, 0.01, 0.08, 0.22, 0.38, 0.53, 0.65, 0.74,
  0.78, 0.78, 0.74, 0.65, 0.53, 0.38, 0.22, 0.08, 0.01, 0, 0, 0,
]

/** Share of residents at home, and of jobs occupied, by hour: who is inside buildings in an emergency. */
export const AT_HOME = [
  0.95, 0.95, 0.95, 0.95, 0.95, 0.93, 0.85, 0.6, 0.45, 0.4, 0.4, 0.42,
  0.45, 0.45, 0.42, 0.42, 0.48, 0.6, 0.72, 0.82, 0.88, 0.92, 0.94, 0.95,
]
export const AT_WORK = [
  0.03, 0.03, 0.03, 0.03, 0.03, 0.05, 0.12, 0.45, 0.85, 0.9, 0.9, 0.88,
  0.75, 0.85, 0.9, 0.9, 0.85, 0.6, 0.3, 0.15, 0.08, 0.05, 0.04, 0.03,
]

export const PEAK_HOUR = { traffic: 18, load: 20 }

const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length
/** Peak over average demand, so the daily curve integrates to the modelled average load. */
export const LOAD_PEAK_FACTOR = 1 / mean(LOAD)

export const hourLabel = (h: number) => `${String(h).padStart(2, '0')}:00`
