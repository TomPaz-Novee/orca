// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import {
  ANNOTATE_PALETTE_POSITION_STORAGE_KEY,
  LEGACY_ANNOTATE_PALETTE_POSITION_STORAGE_KEY,
  parseAnnotatePalettePosition,
  reloadAnnotatePalettePosition,
  setAnnotatePalettePosition
} from './annotate-palette-position-store'

afterEach(() => {
  window.localStorage.removeItem(ANNOTATE_PALETTE_POSITION_STORAGE_KEY)
  window.localStorage.removeItem(LEGACY_ANNOTATE_PALETTE_POSITION_STORAGE_KEY)
})

describe('annotate palette saved position', () => {
  it('reads back both axes', () => {
    expect(parseAnnotatePalettePosition(JSON.stringify({ x: 0.2, y: 0.9 }))).toEqual({
      x: 0.2,
      y: 0.9
    })
  })

  it('maps an earlier horizontal-only position to the bottom default, keeping x', () => {
    expect(parseAnnotatePalettePosition('0.25')).toEqual({ x: 0.25, y: 1 })
  })

  it('migrates a legacy saved top position (y=0) to bottom while keeping an intentional top save afterwards', () => {
    window.localStorage.removeItem(ANNOTATE_PALETTE_POSITION_STORAGE_KEY)
    window.localStorage.setItem(
      LEGACY_ANNOTATE_PALETTE_POSITION_STORAGE_KEY,
      JSON.stringify({ x: 0.3, y: 0 })
    )
    expect(reloadAnnotatePalettePosition()).toEqual({ x: 0.3, y: 1 })

    // Explicitly moving the palette back to the top after migration is preserved.
    setAnnotatePalettePosition({ x: 0.3, y: 0 })
    expect(reloadAnnotatePalettePosition()).toEqual({ x: 0.3, y: 0 })
  })

  it('keeps a legacy position that was already dragged away from the top', () => {
    window.localStorage.removeItem(ANNOTATE_PALETTE_POSITION_STORAGE_KEY)
    window.localStorage.setItem(
      LEGACY_ANNOTATE_PALETTE_POSITION_STORAGE_KEY,
      JSON.stringify({ x: 0.2, y: 0.6 })
    )
    expect(reloadAnnotatePalettePosition()).toEqual({ x: 0.2, y: 0.6 })
  })

  it('falls back to bottom centre for missing, damaged or out-of-range values', () => {
    expect(parseAnnotatePalettePosition(null)).toEqual({ x: 0.5, y: 1 })
    expect(parseAnnotatePalettePosition('{not json')).toEqual({ x: 0.5, y: 1 })
    expect(parseAnnotatePalettePosition('{"x":"left"}')).toEqual({ x: 0.5, y: 1 })
    expect(parseAnnotatePalettePosition('{"x":-3,"y":7}')).toEqual({ x: 0, y: 1 })
  })
})
