// Relief and flood history for Kyzylorda, cut to the city's bounding box and stored as small grids
// in public/data/terrain (read by the AI City Planner's site-suitability check).
//   Relief: Copernicus DEM GLO-30 (ESA / Airbus, free licence), AWS open data bucket.
//   Water:  JRC Global Surface Water 1984–2021, "occurrence" = % of months the pixel was water
//           (EC JRC / Google, Pekel et al. 2016, Nature).
// Both are read with HTTP range requests: only the city's part of each file is downloaded.
import { mkdir, writeFile } from 'node:fs/promises'
import { fromUrl } from 'geotiff'

const BBOX = { w: 65.38, s: 44.74, e: 65.62, n: 44.92 } // same area the twin covers
const STEP = 1 / 1200 // 3 arc-seconds ≈ 66 × 93 m at this latitude
const OUT = 'public/data/terrain'

const SOURCES = {
  dem: 'https://copernicus-dem-30m.s3.amazonaws.com/Copernicus_DSM_COG_10_N44_00_E065_00_DEM/Copernicus_DSM_COG_10_N44_00_E065_00_DEM.tif',
  water: 'https://storage.googleapis.com/global-surface-water/downloads2021/occurrence/occurrence_60E_50Nv1_4_2021.tif',
}

const W = Math.round((BBOX.e - BBOX.w) / STEP)
const H = Math.round((BBOX.n - BBOX.s) / STEP)

/** Resample a georeferenced raster onto our grid (row 0 = north), averaging the source pixels in each cell. */
async function cut(url, { nodata, max }) {
  const tiff = await fromUrl(url, { allowFullFile: false })
  const img = await tiff.getImage()
  const [ox, oy] = img.getOrigin()
  const [rx, ry] = img.getResolution() // ry is negative
  const px = (lon) => Math.floor((lon - ox) / rx)
  const py = (lat) => Math.floor((lat - oy) / ry)
  const window = [px(BBOX.w), py(BBOX.n), px(BBOX.e) + 1, py(BBOX.s) + 1]
  const [raster] = await img.readRasters({ window })
  const ww = window[2] - window[0]
  const out = new Float32Array(W * H)
  for (let r = 0; r < H; r++)
    for (let c = 0; c < W; c++) {
      const lon0 = BBOX.w + c * STEP, lat0 = BBOX.n - r * STEP
      const x0 = px(lon0) - window[0], x1 = Math.max(x0 + 1, px(lon0 + STEP) - window[0])
      const y0 = py(lat0) - window[1], y1 = Math.max(y0 + 1, py(lat0 - STEP) - window[1])
      let sum = 0, n = 0, top = -Infinity
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          const v = raster[y * ww + x]
          if (v === nodata || v === undefined || v > max) continue
          sum += v
          n++
          top = Math.max(top, v)
        }
      out[r * W + c] = n ? (max <= 100 ? top : sum / n) : NaN
    }
  return { out, meta: { resolution: [rx, ry], window } }
}

const dem = await cut(SOURCES.dem, { nodata: -32767, max: 9000 })
// Water: keep the highest occurrence in each cell, so a flooded strip is not averaged away.
const water = await cut(SOURCES.water, { nodata: 255, max: 100 })

const i16 = Int16Array.from(dem.out, (v) => (Number.isNaN(v) ? -32768 : Math.round(v * 10))) // decimetres
const u8 = Uint8Array.from(water.out, (v) => (Number.isNaN(v) ? 0 : Math.round(v)))
await mkdir(OUT, { recursive: true })
await writeFile(`${OUT}/dem.bin`, Buffer.from(i16.buffer))
await writeFile(`${OUT}/water.bin`, Buffer.from(u8.buffer))
const valid = i16.filter((v) => v !== -32768)
const stats = { min: Math.min(...valid) / 10, max: Math.max(...valid) / 10, floodedCells: u8.filter((v) => v > 0).length }
await writeFile(
  `${OUT}/meta.json`,
  JSON.stringify(
    {
      bbox: BBOX, step: STEP, width: W, height: H, rowOrder: 'north-to-south',
      dem: { file: 'dem.bin', type: 'int16', unit: 'decimetre', nodata: -32768, source: 'Copernicus DEM GLO-30 (ESA, Airbus), © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018, provided under COPERNICUS by the European Union and ESA', url: 'https://registry.opendata.aws/copernicus-dem/' },
      water: { file: 'water.bin', type: 'uint8', unit: '% of months with water, 1984–2021 (max per cell)', source: 'EC JRC / Google, Global Surface Water v1.4 (Pekel et al. 2016, Nature)', url: 'https://global-surface-water.appspot.com/' },
      stats, builtAt: new Date().toISOString().slice(0, 10),
    },
    null,
    1,
  ),
)
console.log(`grid ${W}×${H}, elevation ${stats.min}…${stats.max} m, cells ever under water: ${stats.floodedCells}`)
