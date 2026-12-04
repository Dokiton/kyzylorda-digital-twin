import type { Daylight } from '../../config'

// One texture tile = 8 × 8 window bays; a bay is 3 m wide and one 3.2 m storey high.
const CELL = 32
const GRID = 8
export const FACADE_TILE_M = { width: 3 * GRID, height: 3.2 * GRID }

function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Seamless facade texture. The wall itself stays transparent so the building's own
 * extrusion colour shows through; only windows, frames and floor slabs are painted.
 */
function drawFacade(daylight: Daylight): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = CELL * GRID
  const ctx = canvas.getContext('2d')!
  const rnd = random(daylight === 'day' ? 7 : 11)

  for (let row = 0; row < GRID; row++) {
    for (let col = 0; col < GRID; col++) {
      const x = col * CELL
      const y = row * CELL
      ctx.fillStyle = 'rgba(0, 0, 0, 0.14)' // floor slab
      ctx.fillRect(x, y + CELL - 2, CELL, 2)

      const [wx, wy, ww, wh] = [x + 8, y + 7, 16, 17]
      ctx.fillStyle = daylight === 'day' ? 'rgba(51, 65, 85, 0.9)' : 'rgba(20, 20, 24, 0.95)'
      ctx.fillRect(wx - 1.5, wy - 1.5, ww + 3, wh + 3)

      const glass = ctx.createLinearGradient(wx, wy, wx + ww * 0.4, wy + wh)
      if (daylight === 'day') {
        // Sky reflection: bright zenith fading to a deeper blue, some windows with curtains.
        const curtain = rnd() < 0.18
        glass.addColorStop(0, curtain ? '#efe6d6' : '#e0efff')
        glass.addColorStop(0.55, curtain ? '#d9cdb8' : '#9cc3e6')
        glass.addColorStop(1, curtain ? '#c4b59c' : '#5f87ad')
      } else {
        const r = rnd()
        const [a, b] = r < 0.3 ? ['#ffe3a6', '#ffb44f'] : r < 0.36 ? ['#dbe8ff', '#9fb8e8'] : ['#1c2433', '#111723']
        glass.addColorStop(0, a)
        glass.addColorStop(1, b)
      }
      ctx.fillStyle = glass
      ctx.fillRect(wx, wy, ww, wh)

      if (daylight === 'day') {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.35)' // glare streak
        ctx.beginPath()
        ctx.moveTo(wx + 2, wy + wh)
        ctx.lineTo(wx + 6, wy + wh)
        ctx.lineTo(wx + ww - 2, wy)
        ctx.lineTo(wx + ww - 6, wy)
        ctx.fill()
      }
      ctx.fillStyle = daylight === 'day' ? 'rgba(51, 65, 85, 0.9)' : 'rgba(20, 20, 24, 0.95)'
      ctx.fillRect(wx + ww / 2 - 0.75, wy, 1.5, wh) // mullion
    }
  }
  return canvas
}

const cache = new Map<Daylight, HTMLCanvasElement>()
export const facadeTexture = (daylight: Daylight) => {
  if (!cache.has(daylight)) cache.set(daylight, drawFacade(daylight))
  return cache.get(daylight)!
}
