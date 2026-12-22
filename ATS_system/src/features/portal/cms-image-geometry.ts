export type ImageAdjustment = { mode: 'automatic' | 'manual'; x: number; y: number; zoom: number; focalX: number; focalY: number }
export const centeredAdjustment = (): ImageAdjustment => ({ mode: 'automatic', x: 0.5, y: 0.5, zoom: 1, focalX: 0.5, focalY: 0.5 })
export const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value))

export function cropRegion(width: number, height: number, ratio: number, adjustment: ImageAdjustment) {
  const normalizedRatio = ratio * height / width
  const w = Math.min(1, normalizedRatio) / adjustment.zoom
  const h = Math.min(1, 1 / normalizedRatio) / adjustment.zoom
  // Round down extents so floating point addition never exceeds backend bounds.
  const down = (value: number) => Math.floor(value * 1e8) / 1e8
  return { x: down(clamp(adjustment.x - w / 2, 0, 1 - w)), y: down(clamp(adjustment.y - h / 2, 0, 1 - h)), width: down(w), height: down(h) }
}

export function panCrop(region: { x: number; y: number; width: number; height: number }, dx: number, dy: number) {
  return { x: clamp(region.x + region.width / 2 - dx * region.width, region.width / 2, 1 - region.width / 2),
    y: clamp(region.y + region.height / 2 - dy * region.height, region.height / 2, 1 - region.height / 2) }
}
