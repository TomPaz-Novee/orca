import { widestPaletteWidth } from './palette-focus-and-fit'
import { PALETTE_BOTTOM_INSET_PX, PALETTE_EDGE_INSET_PX } from './palette-placement'
import { useLayoutEffect, type RefObject } from 'react'

export const BROWSER_FIND_BAR_ATTRIBUTE = 'data-browser-find-bar'
export const BROWSER_BOTTOM_BAR_ATTRIBUTE = 'data-browser-bottom-bar'
const BROWSER_LINK_STATUS_ATTRIBUTE = 'data-browser-link-status'
const BROWSER_LINK_STATUS_VISIBLE_ATTRIBUTE = 'data-browser-link-status-visible'
const PALETTE_TOP_PX = PALETTE_EDGE_INSET_PX

const BOTTOM_CANDIDATE_SELECTOR = `[${BROWSER_LINK_STATUS_ATTRIBUTE}], [${BROWSER_BOTTOM_BAR_ATTRIBUTE}]`
const BOTTOM_VISIBLE_SELECTOR = `[${BROWSER_LINK_STATUS_VISIBLE_ATTRIBUTE}], [${BROWSER_BOTTOM_BAR_ATTRIBUTE}]`

function observePaletteEdgeClearance(
  bounds: HTMLElement,
  palette: HTMLElement,
  labelProbe: HTMLElement,
  updateTop: (top: number) => void,
  updateBottomInset?: (inset: number) => void
): () => void {
  const measure = (): void => {
    const boundsRect = bounds.getBoundingClientRect()
    const paletteRect = palette.getBoundingClientRect()
    const findBar = bounds.querySelector<HTMLElement>(`[${BROWSER_FIND_BAR_ATTRIBUTE}]`)
    if (!findBar) {
      updateTop(PALETTE_TOP_PX)
    } else {
      const findRect = findBar.getBoundingClientRect()
      const overlaps =
        paletteRect.left < findRect.right &&
        paletteRect.left + widestPaletteWidth(bounds, labelProbe) > findRect.left
      updateTop(overlaps ? findRect.bottom - boundsRect.top + PALETTE_TOP_PX : PALETTE_TOP_PX)
    }
    if (updateBottomInset) {
      let bottomInset = PALETTE_BOTTOM_INSET_PX
      for (const bar of bounds.querySelectorAll<HTMLElement>(BOTTOM_VISIBLE_SELECTOR)) {
        const barRect = bar.getBoundingClientRect()
        if (barRect.width <= 0 || barRect.height <= 0) {
          continue
        }
        if (paletteRect.left < barRect.right && paletteRect.right > barRect.left) {
          bottomInset = Math.max(
            bottomInset,
            Math.ceil(boundsRect.bottom - barRect.top + PALETTE_EDGE_INSET_PX)
          )
        }
      }
      updateBottomInset(bottomInset)
    }
  }
  const resize = new ResizeObserver(measure)
  resize.observe(bounds)
  resize.observe(labelProbe)
  resize.observe(palette)
  const styles = new MutationObserver(measure)
  let observedFind: HTMLElement | null | undefined
  let observedBottomBars: HTMLElement[] = []
  const refresh = (): void => {
    const find = bounds.querySelector<HTMLElement>(`[${BROWSER_FIND_BAR_ATTRIBUTE}]`)
    const bottomBars = Array.from(bounds.querySelectorAll<HTMLElement>(BOTTOM_CANDIDATE_SELECTOR))
    const bottomChanged =
      bottomBars.length !== observedBottomBars.length ||
      bottomBars.some((bar, index) => bar !== observedBottomBars[index])
    if (find !== observedFind || bottomChanged) {
      if (observedFind) {
        resize.unobserve(observedFind)
      }
      for (const bar of observedBottomBars) {
        resize.unobserve(bar)
      }
      observedFind = find
      observedBottomBars = bottomBars
      styles.disconnect()
      styles.observe(palette, { attributes: true, attributeFilter: ['style'] })
      if (find) {
        resize.observe(find)
        styles.observe(find, { attributes: true, attributeFilter: ['style', 'class'] })
      }
      for (const bar of bottomBars) {
        resize.observe(bar)
        styles.observe(bar, {
          attributes: true,
          attributeFilter: [
            'style',
            'class',
            BROWSER_LINK_STATUS_VISIBLE_ATTRIBUTE,
            BROWSER_BOTTOM_BAR_ATTRIBUTE
          ]
        })
      }
    }
    measure()
  }
  refresh()
  const observer = new MutationObserver(refresh)
  observer.observe(bounds, { childList: true })
  return () => {
    resize.disconnect()
    observer.disconnect()
    styles.disconnect()
  }
}

/**
 * Reports the vertical limits the palette must stay within: below an overlapping find bar at the top, and
 * above any visible link status bubble or bottom bar at the bottom.
 */
export function usePaletteTopOffset(
  bounds: HTMLElement | null,
  paletteRef: RefObject<HTMLElement | null>,
  labelProbeRef: RefObject<HTMLElement | null>,
  left: number | null,
  onMinTopChange: (top: number) => void,
  onBottomInsetChange?: (inset: number) => void
): void {
  useLayoutEffect(() => {
    const palette = paletteRef.current
    const labelProbe = labelProbeRef.current
    if (!bounds || !palette || !labelProbe) {
      return
    }
    return observePaletteEdgeClearance(
      bounds,
      palette,
      labelProbe,
      onMinTopChange,
      onBottomInsetChange
    )
  }, [bounds, left, paletteRef, labelProbeRef, onMinTopChange, onBottomInsetChange])
}
