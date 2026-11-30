import { useSyncExternalStore } from 'react'

// One app-wide position: people slide the palette off their own site's header, which sits in the same place on every page.
export const ANNOTATE_PALETTE_POSITION_STORAGE_KEY = 'orca.browser.annotate-palette-position-v2'
export const LEGACY_ANNOTATE_PALETTE_POSITION_STORAGE_KEY = 'orca.browser.annotate-palette-position'

/** Each axis is a 0–1 fraction of the palette's free travel in the page area. */
export type AnnotatePalettePosition = { x: number; y: number }

/** Bottom centre: where the palette first appears. */
export const DEFAULT_ANNOTATE_PALETTE_POSITION: AnnotatePalettePosition = { x: 0.5, y: 1 }

let cachedPosition: AnnotatePalettePosition | null = null
const listeners = new Set<() => void>()

function clampUnit(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(1, Math.max(0, value))
    : fallback
}

/** Parses a stored value; a bare number is the earlier horizontal-only position mapped to the bottom default. */
export function parseAnnotatePalettePosition(raw: string | null): AnnotatePalettePosition {
  if (raw === null) {
    return DEFAULT_ANNOTATE_PALETTE_POSITION
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return DEFAULT_ANNOTATE_PALETTE_POSITION
  }
  if (typeof parsed === 'number') {
    return {
      x: clampUnit(parsed, DEFAULT_ANNOTATE_PALETTE_POSITION.x),
      y: DEFAULT_ANNOTATE_PALETTE_POSITION.y
    }
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return DEFAULT_ANNOTATE_PALETTE_POSITION
  }
  return {
    x: clampUnit('x' in parsed ? parsed.x : undefined, DEFAULT_ANNOTATE_PALETTE_POSITION.x),
    y: clampUnit('y' in parsed ? parsed.y : undefined, DEFAULT_ANNOTATE_PALETTE_POSITION.y)
  }
}

/** Maps a pre-bottom saved top position (y=0 or bare horizontal number) to the bottom default, keeping x. */
export function migrateLegacyAnnotatePalettePosition(raw: string | null): AnnotatePalettePosition {
  const parsed = parseAnnotatePalettePosition(raw)
  return parsed.y === 0 ? { x: parsed.x, y: DEFAULT_ANNOTATE_PALETTE_POSITION.y } : parsed
}

function readStoredPosition(): AnnotatePalettePosition {
  try {
    const raw = window.localStorage.getItem(ANNOTATE_PALETTE_POSITION_STORAGE_KEY)
    if (raw !== null) {
      return parseAnnotatePalettePosition(raw)
    }
    const legacyRaw = window.localStorage.getItem(LEGACY_ANNOTATE_PALETTE_POSITION_STORAGE_KEY)
    if (legacyRaw === null) {
      return DEFAULT_ANNOTATE_PALETTE_POSITION
    }
    const migrated = migrateLegacyAnnotatePalettePosition(legacyRaw)
    try {
      window.localStorage.setItem(ANNOTATE_PALETTE_POSITION_STORAGE_KEY, JSON.stringify(migrated))
    } catch {
      // Storage write can fail in restricted environments; still return the migrated position.
    }
    return migrated
  } catch {
    return DEFAULT_ANNOTATE_PALETTE_POSITION
  }
}

export function getAnnotatePalettePosition(): AnnotatePalettePosition {
  cachedPosition ??= readStoredPosition()
  return cachedPosition
}

/** Re-reads the stored position (including one-time legacy migration), notifying subscribers if it changed. */
export function reloadAnnotatePalettePosition(): AnnotatePalettePosition {
  const prev = cachedPosition
  cachedPosition = null
  const next = getAnnotatePalettePosition()
  if (!prev || prev.x !== next.x || prev.y !== next.y) {
    for (const listener of listeners) {
      listener()
    }
  }
  return next
}

export function setAnnotatePalettePosition(position: AnnotatePalettePosition): void {
  const next = {
    x: clampUnit(position.x, DEFAULT_ANNOTATE_PALETTE_POSITION.x),
    y: clampUnit(position.y, DEFAULT_ANNOTATE_PALETTE_POSITION.y)
  }
  const current = getAnnotatePalettePosition()
  if (next.x === current.x && next.y === current.y) {
    return
  }
  cachedPosition = next
  try {
    window.localStorage.setItem(ANNOTATE_PALETTE_POSITION_STORAGE_KEY, JSON.stringify(next))
  } catch {
    // Storage can be unavailable; the position still holds for this session.
  }
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The saved palette position (x 0.5 = centred, y 0 = top, y 1 = bottom). */
export function useAnnotatePalettePosition(): AnnotatePalettePosition {
  return useSyncExternalStore(subscribe, getAnnotatePalettePosition, getAnnotatePalettePosition)
}

function getPopupSide(): 'top' | 'bottom' {
  return getAnnotatePalettePosition().y >= 0.5 ? 'top' : 'bottom'
}

/** Palette tooltips and menus open toward the page's middle, so a low palette doesn't push them off the page. */
export function useAnnotatePalettePopupSide(): 'top' | 'bottom' {
  return useSyncExternalStore(subscribe, getPopupSide, getPopupSide)
}
