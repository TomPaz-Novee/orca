import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type RefObject
} from 'react'
import { acquireWebviewsDragPassthrough } from '../../host-guest/drag/webview-drag-passthrough'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import {
  DEFAULT_ANNOTATE_PALETTE_POSITION,
  type AnnotatePalettePosition
} from './annotate-palette-position-store'
import {
  PALETTE_BOTTOM_INSET_PX,
  PALETTE_EDGE_INSET_PX,
  clampPaletteOffset,
  effectivePaletteBoundsHeight,
  measurePaletteSizes,
  paletteKeyMove,
  paletteMeasuredLayout,
  paletteDragRest,
  paletteHintPlacement,
  paletteReanchor,
  paletteShownPosition,
  samePaletteSizes,
  type PaletteLayout,
  type PaletteSizes
} from './palette-placement'

const SNAP_ANIMATION_MS = 180

type PaletteDragOptions = {
  bounds: HTMLElement | null
  paletteRef: RefObject<HTMLElement | null>
  position: AnnotatePalettePosition
  minTop: number
  bottomInset?: number
  onPositionChange: (position: AnnotatePalettePosition) => void
  hintHeight?: number
}

type PaletteDragResult = {
  left: number | null
  top: number
  canMove: boolean
  dragging: boolean
  snapping: boolean
  shownPosition: AnnotatePalettePosition
  hintPlacement: CSSProperties
  gripProps: Pick<
    React.HTMLAttributes<HTMLElement>,
    'onPointerDown' | 'onDoubleClick' | 'onKeyDown'
  >
}

/** Placement and drag for a palette inside a bounds element, on both axes. */
export function usePaletteDrag({
  bounds,
  paletteRef,
  position,
  minTop,
  bottomInset = PALETTE_BOTTOM_INSET_PX,
  onPositionChange,
  hintHeight
}: PaletteDragOptions): PaletteDragResult {
  const { x, y } = position
  const topMin = Math.max(PALETTE_EDGE_INSET_PX, minTop)
  const resolvedBottomInset = Math.max(PALETTE_BOTTOM_INSET_PX, bottomInset)
  const [layout, setLayout] = useState<PaletteLayout | null>(null)
  const [dragging, setDragging] = useState(false)
  const [snapping, setSnapping] = useState(false)
  const snapTimerRef = useRef<number | undefined>(undefined)
  // A drag in progress reads the latest limits, so moving over a find bar or bottom bubble still clears it.
  const topMinRef = useRef(topMin)
  const bottomInsetRef = useRef(resolvedBottomInset)
  // The drag in progress and the raw sizes its clamp was computed for.
  const dragRef = useRef<{ end: (commit: boolean) => void; sizes: PaletteSizes } | null>(null)

  useLayoutEffect(() => {
    topMinRef.current = topMin
    bottomInsetRef.current = resolvedBottomInset
  }, [topMin, resolvedBottomInset])

  useLayoutEffect(() => {
    const palette = paletteRef.current
    if (!bounds || !palette) {
      return
    }
    const measure = (): void => {
      const rawSizes = measurePaletteSizes(bounds, palette)
      // A hidden pane measures zero; keep the last layout so the saved position isn't recomputed from nothing.
      if (rawSizes.boundsWidth === 0) {
        // Hidden mid-drag: end it so the pages get pointer input back.
        dragRef.current?.end(false)
        return
      }
      // The drag's clamp was computed for the old sizes (a resize, or a tool switch or capability change that
      // reshaped the palette); give up the drag rather than move out of bounds or past where it can travel. The
      // release checks the sizes again, for a resize it sees before this observer does.
      const drag = dragRef.current
      if (drag) {
        if (!samePaletteSizes(rawSizes, drag.sizes)) {
          drag.end(false)
        } else {
          // The drag owns the position until it ends; a re-render now would put the palette back mid-drag.
          return
        }
      }
      const sizes = {
        ...rawSizes,
        boundsHeight: effectivePaletteBoundsHeight(rawSizes.boundsHeight, resolvedBottomInset)
      }
      setLayout((prev) => paletteMeasuredLayout(prev, sizes, { x, y }, topMin))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(measure)
    observer.observe(bounds)
    observer.observe(palette)
    return () => observer.disconnect()
  }, [bounds, paletteRef, x, y, topMin, resolvedBottomInset])

  // Unmount mid-drag (Done, Esc, navigation) must still give pointer input back to the page.
  useEffect(() => {
    return () => {
      dragRef.current?.end(false)
      window.clearTimeout(snapTimerRef.current)
    }
  }, [])

  const canMoveX =
    layout !== null && layout.boundsWidth - layout.paletteWidth - PALETTE_EDGE_INSET_PX * 2 > 0
  const canMoveY =
    layout !== null &&
    layout.boundsHeight - layout.paletteHeight - PALETTE_EDGE_INSET_PX - layout.topMin > 0
  const canMove = canMoveX || canMoveY
  const shownPosition = layout ? paletteShownPosition(layout) : position

  const commitPosition = (
    next: AnnotatePalettePosition,
    animate: boolean,
    reanchor: 'both' | 'x' | 'y' | 'none' = 'both'
  ): void => {
    if (animate) {
      setSnapping(true)
      window.clearTimeout(snapTimerRef.current)
      snapTimerRef.current = window.setTimeout(() => setSnapping(false), SNAP_ANIMATION_MS)
    }
    const clamped = { x: Math.min(1, Math.max(0, next.x)), y: Math.min(1, Math.max(0, next.y)) }
    if (clamped.x === x && clamped.y === y && layout && reanchor !== 'none') {
      const axis = reanchor === 'both' ? undefined : reanchor
      setLayout(paletteReanchor(layout, clamped, topMinRef.current, axis))
    }
    onPositionChange(clamped)
  }

  return {
    left: layout?.left ?? null,
    top: layout?.top ?? topMin,
    canMove,
    dragging,
    snapping,
    shownPosition,
    hintPlacement: layout ? paletteHintPlacement(layout, hintHeight) : {},
    gripProps: {
      onPointerDown: (event) => {
        const palette = paletteRef.current
        if (event.button !== 0 || !layout || !canMove || !bounds || !palette || dragRef.current) {
          return
        }
        event.preventDefault()
        const grip = event.currentTarget
        const pointerId = event.pointerId
        // Focus the grip so Esc reaches the drag (and not a focused page, which would exit the mode).
        // focusVisible:false: a mouse drag shouldn't leave a keyboard focus ring on the grip.
        grip.focus({ preventScroll: true, focusVisible: false })
        grip.setPointerCapture?.(pointerId)
        // Pages would swallow the pointer once it crosses them; let the drag see every move.
        const releasePassthrough = acquireWebviewsDragPassthrough()
        const dragSizes = measurePaletteSizes(bounds, palette)
        const {
          boundsWidth,
          boundsHeight: rawBoundsHeight,
          paletteWidth,
          paletteHeight
        } = dragSizes
        const startX = event.clientX
        const startY = event.clientY
        const startLeft = layout.left
        const startTop = layout.top
        const dragStart = { ...layout, saved: position }
        // Where the pointer is now, unclamped: the release's own point when it comes (it can differ from the last
        // move), else the last held move. The find bar can close between the last move and the release, so the clamp
        // is applied again then (an axis the pointer isn't away from its start on keeps its saved place).
        let endX = startX
        let endY = startY
        setDragging(true)

        const onMove = (moveEvent: PointerEvent): void => {
          if (moveEvent.pointerId !== pointerId) {
            return
          }
          if (moveEvent.buttons === 0) {
            // The release was missed (outside the window): this hover is past it, so the last held move is where the
            // palette was let go.
            endDrag(true)
            return
          }
          endX = moveEvent.clientX
          endY = moveEvent.clientY
          const previewLeft = clampPaletteOffset(
            startLeft + endX - startX,
            boundsWidth,
            paletteWidth
          )
          const previewTop = clampPaletteOffset(
            startTop + endY - startY,
            effectivePaletteBoundsHeight(rawBoundsHeight, bottomInsetRef.current),
            paletteHeight,
            topMinRef.current
          )
          // Why straight to the style: one state write per drag, not one render per pointer move.
          palette.style.left = `${previewLeft}px`
          palette.style.top = `${previewTop}px`
        }
        const onUp = (upEvent: PointerEvent): void => {
          if (upEvent.pointerId === pointerId) {
            endX = upEvent.clientX
            endY = upEvent.clientY
            endDrag(true)
          }
        }
        const onCancel = (): void => endDrag(false)
        const onKeyDown = (keyEvent: KeyboardEvent): void => {
          if (keyEvent.key !== 'Escape') {
            return
          }
          // Esc mid-drag puts the palette back and must not also exit the mode: registered first on the app key router,
          // ahead of the picker's and the mode's Esc owners.
          keyEvent.preventDefault()
          keyEvent.stopImmediatePropagation()
          endDrag(false)
        }
        const endDrag = (commit: boolean): void => {
          grip.removeEventListener('pointermove', onMove)
          grip.removeEventListener('pointerup', onUp)
          grip.removeEventListener('pointercancel', onCancel)
          grip.removeEventListener('lostpointercapture', onCancel)
          window.removeEventListener('blur', onCancel)
          removeAppKeyListener('keydown', onKeyDown)
          releasePassthrough()
          dragRef.current = null
          // The page or palette can change size before the observer reports it (it runs after layout; a release can
          // come first). The drag's clamp and fractions belong to the old sizes, so it ends as the observer would have
          // ended it: nothing saved, laid out again for the sizes now.
          const sizesNow = measurePaletteSizes(bounds, palette)
          const resized = !samePaletteSizes(sizesNow, dragSizes)
          // Top and bottom limits that moved mid-drag apply where the palette comes to rest too: the measure effect
          // skipped them while the drag owned the position.
          const restTopMin = topMinRef.current
          const restBoundsHeight = effectivePaletteBoundsHeight(
            sizesNow.boundsHeight,
            bottomInsetRef.current
          )
          const released =
            commit && !resized
              ? {
                  left: endX === startX ? null : startLeft + endX - startX,
                  top: endY === startY ? null : startTop + endY - startY
                }
              : null
          const rest = paletteDragRest(dragStart, released, restTopMin, restBoundsHeight)
          setLayout((prev) => {
            if (!prev) {
              return prev
            }
            const restLayout = {
              ...prev,
              boundsHeight: restBoundsHeight,
              left: rest.left,
              top: rest.top,
              topMin: restTopMin
            }
            const nextSizes = { ...sizesNow, boundsHeight: restBoundsHeight }
            return resized && sizesNow.boundsWidth !== 0
              ? paletteMeasuredLayout(restLayout, nextSizes, dragStart.saved, restTopMin)
              : restLayout
          })
          // The drag wrote the style directly, and React skips a value equal to its last render (a snap back to
          // where the drag started): write the resting place too.
          palette.style.left = `${rest.left}px`
          palette.style.top = `${rest.top}px`
          setDragging(false)
          if (rest.save) {
            commitPosition(rest.save, rest.snapped, 'none')
          }
        }
        grip.addEventListener('pointermove', onMove)
        grip.addEventListener('pointerup', onUp)
        grip.addEventListener('pointercancel', onCancel)
        grip.addEventListener('lostpointercapture', onCancel)
        window.addEventListener('blur', onCancel)
        addAppKeyListener('keydown', onKeyDown, { first: true })
        dragRef.current = { end: endDrag, sizes: dragSizes }
      },
      onDoubleClick: () => commitPosition(DEFAULT_ANNOTATE_PALETTE_POSITION, true),
      onKeyDown: (event) => {
        if (dragRef.current) {
          return
        }
        const move = paletteKeyMove(
          event.key,
          event.shiftKey,
          shownPosition,
          position,
          canMoveX,
          canMoveY
        )
        if (move === null) {
          return
        }
        event.preventDefault()
        if (move.moves) {
          commitPosition(move.next, false, move.axis)
        }
      }
    }
  }
}
