import {
  bindDrag,
  createChange,
  createMove,
  createRovingFocus,
  createViewport,
  css,
  definePrimitive,
  isFocusFromKeyboard,
  live,
  selects,
  spatialMove,
  type MoveDraft,
  type MovePoint,
  type Viewport
} from '@ui-sdk/core'
import { FAR_ZOOM, FIT_MARGIN, type Size } from './model'

// The diagram's canvas as a UI SDK primitive: a frame the user pans and zooms (`createViewport`),
// holding a world of tables they drag or nudge (`createMove`) and walk between with the arrow keys
// (`createRovingFocus` with `spatialMove`), and an overview that shows what part is in view.
// Canvas.tsx renders it. Panning, zooming and a drag in progress are live state: they are written
// straight to the elements and render nothing.

export type Positions = Record<string, MovePoint>

export const MIN_ZOOM = 0.1
export const MAX_ZOOM = 2

interface CanvasOptions {
  // Every table's top-left corner, by table key.
  positions?: Positions
  onPositionsChange?: (positions: Positions) => void
  // The pan and zoom to start at. Without one, `open` is asked once the frame's size is known.
  defaultViewport?: Viewport
  viewport?: Viewport
  onViewportChange?: (viewport: Viewport) => void
  open?: (frame: Size) => Viewport
  // A drag as it goes (null when it ends), for what is drawn from the tables' positions: the lines.
  onDraftChange?: (draft: MoveDraft | null) => void
}

interface CanvasState {
  positions: Positions
  moving: MoveDraft | null
  viewport: Viewport
  focused: string | null
  frame: Size
}

export const canvas = definePrimitive({
  name: 'er-canvas',
  options: {
    positions: 'value',
    onPositionsChange: 'callback',
    defaultViewport: 'value',
    viewport: 'value',
    onViewportChange: 'callback',
    open: 'action',
    onDraftChange: 'callback'
  },
  controlled: ['positions', 'viewport'],
  live: ['viewport', 'moving', 'frame'],
  state: (options: CanvasOptions): CanvasState => ({
    positions: options.positions ?? {},
    moving: null,
    viewport: options.viewport ?? options.defaultViewport ?? { x: 0, y: 0, zoom: 1 },
    focused: null,
    frame: { width: 0, height: 0 }
  }),
  sync: (options) => ({
    ...(options.positions === undefined ? {} : { positions: options.positions }),
    ...(options.viewport === undefined ? {} : { viewport: options.viewport })
  }),
  api: (context) => {
    const change = createChange(context)
    const viewport = createViewport(context, {
      key: 'viewport',
      surface: () => context.element('root'),
      set: (value, details) => change('viewport', value, details),
      minZoom: () => MIN_ZOOM,
      maxZoom: () => MAX_ZOOM
    })
    const move = createMove(context, {
      key: 'positions',
      draft: 'moving',
      set: (value, details) => change('positions', value, details),
      scale: () => context.store.get().viewport.zoom,
      onDraftChange: (draft) => context.options().onDraftChange?.(draft),
      label: (key) => context.props<{ label?: string }>('table', key)?.label
    })
    const roving = createRovingFocus<CanvasState, { value: string }>(context, {
      slot: 'table',
      key: 'focused',
      move: spatialMove()
    })
    let opened = false
    return {
      viewport,
      move,
      roving,
      // The frame's size, as it is first known and whenever it changes.
      measured(frame: Size): void {
        context.store.set({ frame })
        if (opened || frame.width === 0 || frame.height === 0) return
        opened = true
        const { defaultViewport, viewport: controlled, open } = context.options()
        if (!defaultViewport && !controlled && open) viewport.setViewport(open(frame))
      },
      // Shows a box of the canvas whole, never closer than 100%.
      fit(rect: { left: number; top: number; right: number; bottom: number }): void {
        viewport.fit(rect, { padding: FIT_MARGIN, maxZoom: 1 })
      },
      // Puts a point of the canvas in the middle of the frame, as the overview does.
      centreOn(point: MovePoint): void {
        const { viewport: now, frame } = context.store.get()
        viewport.setViewport({
          x: frame.width / 2 - point.x * now.zoom,
          y: frame.height / 2 - point.y * now.zoom,
          zoom: now.zoom
        })
      }
    }
  },
  slots: (slot) => ({
    root: slot({
      attrs: () => ({
        tabindex: '0',
        // Whoever renders it positions it (and so holds the world, which is absolute).
        style: css({ overflow: 'clip', 'touch-action': 'none' })
      }),
      live: live((state) => ({
        'data-far': state.viewport.zoom < FAR_ZOOM ? '' : undefined,
        style: css({
          '--zoom': String(state.viewport.zoom),
          '--pan-x': `${state.viewport.x}px`,
          '--pan-y': `${state.viewport.y}px`
        })
      })),
      on: {
        wheel: (event, { api }) => api.viewport.wheel(event),
        pointerdown: (event, { el, api }) => {
          if (event.target === el) api.viewport.pointerdown(event)
        },
        keydown: (event, { api }) => {
          api.viewport.keydown(event)
        }
      },
      bind: (el, { api }) => {
        const measure = (): void => api.measured({ width: el.clientWidth, height: el.clientHeight })
        measure()
        const observer = new ResizeObserver(measure)
        observer.observe(el)
        const stopPan = api.viewport.bindPan(el)
        return () => {
          observer.disconnect()
          stopPan()
        }
      }
    }),
    world: slot({
      attrs: () => ({ style: css({ position: 'absolute', left: '0', top: '0' }) }),
      live: live((state, { api }) => ({ style: api.viewport.style(state) }))
    }),
    table: slot<{ value: string; label?: string }>({
      props: { value: 'string', label: 'string' },
      selects: selects({ focused: ({ key }) => [key, null] }),
      attrs: (state, part) => ({
        tabindex: part.api.roving.tabIndex(state, part),
        style: css({
          position: 'absolute',
          left: `${state.positions[part.key]?.x ?? 0}px`,
          top: `${state.positions[part.key]?.y ?? 0}px`,
          'touch-action': 'none'
        })
      }),
      live: live((state, { api, key }) => ({
        'data-dragging': api.move.dragging(state, key) ? '' : undefined,
        style: api.move.style(state, key)
      })),
      on: {
        keydown: (event, { el, api, key }) => {
          if (!el || api.move.keydown(event, key)) return
          api.roving.keydown(event, el)
        },
        pointerdown: (event, { el, api, key }) => {
          if (el && event.button === 0) api.move.pointerdown(event, key, el)
        },
        // Arriving by keyboard, a table off screen is brought into view. A click needs none, and
        // panning under the pointer would move the table it is about to drag.
        focus: (_event, { el, api }) => {
          if (el && isFocusFromKeyboard()) {
            api.viewport.reveal(api.viewport.rectOf(el), { padding: FIT_MARGIN })
          }
        }
      },
      bind: (el, part) => part.api.roving.bind(el, part)
    }),
    // The zoom as a percentage, for a label.
    zoom: slot<object, { percent: number }>({
      state: (state) => ({ percent: Math.round(state.viewport.zoom * 100) })
    }),
    // The overview: an SVG whose viewBox is the whole drawing, so its own coordinates are the
    // canvas's. A press or drag on it centres the frame on that point.
    overview: slot({
      on: {
        pointerdown: (event, { el, api }) => {
          const svg = el as unknown as SVGSVGElement | undefined
          if (!svg || event.button !== 0) return
          const go = (x: number, y: number): void => {
            const matrix = svg.getScreenCTM()
            if (!matrix) return
            const point = new DOMPoint(x, y).matrixTransform(matrix.inverse())
            api.centreOn({ x: point.x, y: point.y })
          }
          go(event.clientX, event.clientY)
          bindDrag(el as HTMLElement, event, { onMove: ({ x, y }) => go(x, y), onEnd: () => {} })
        }
      }
    }),
    // The part of the canvas in the frame, as a rectangle on the overview.
    'overview-view': slot({
      live: live((state) => {
        const { x, y, zoom } = state.viewport
        return {
          x: String(-x / zoom),
          y: String(-y / zoom),
          width: String(state.frame.width / zoom),
          height: String(state.frame.height / zoom)
        }
      })
    })
  })
})
