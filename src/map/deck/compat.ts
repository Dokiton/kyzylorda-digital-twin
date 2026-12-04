import type { Map as MlMap } from 'maplibre-gl'

/**
 * deck.gl 9.4 (interleaved MapboxOverlay) reads `map.transform.height`, a MapLibre ≤5 internal
 * that MapLibre 6 removed. Expose just that value so deck can derive its near/far planes.
 */
export function patchMapForDeck(map: MlMap) {
  if ((map as unknown as { transform?: unknown }).transform !== undefined) return
  Object.defineProperty(map, 'transform', {
    configurable: true,
    get: () => ({ height: map.getCanvas().clientHeight }),
  })
}
