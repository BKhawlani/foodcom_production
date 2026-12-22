import { expect, it } from 'vitest'
import { centeredAdjustment, cropRegion, panCrop } from './cms-image-geometry'

it('keeps crops within source bounds, matches profile aspect, and supports zoom/reposition', () => {
  for (const ratio of [16 / 9, 4 / 5, 3 / 2]) {
    for (const x of [0, 0.5, 1]) {
      const region = cropRegion(1800, 1000, ratio, { ...centeredAdjustment(), x, y: x, zoom: 2 })
      expect(region.x).toBeGreaterThanOrEqual(0)
      expect(region.y).toBeGreaterThanOrEqual(0)
      expect(region.x + region.width).toBeLessThanOrEqual(1)
      expect(region.y + region.height).toBeLessThanOrEqual(1)
      expect(region.width * 1800 / (region.height * 1000)).toBeCloseTo(ratio, 5)
    }
  }
})

it('pans by source-relative drag distance without jumping, and clamps at image boundaries', () => {
  const initial = cropRegion(1800, 600, 1.5, { ...centeredAdjustment(), mode: 'manual' })
  expect(initial).toEqual({ x: 0.25, y: 0, width: 0.5, height: 1 })
  expect(panCrop(initial, 0, 0)).toEqual({ x: 0.5, y: 0.5 })
  expect(panCrop(initial, 0.5, 0)).toEqual({ x: 0.25, y: 0.5 })
  expect(panCrop(initial, -10, 10)).toEqual({ x: 0.75, y: 0.5 })
})
