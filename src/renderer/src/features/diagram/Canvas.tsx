import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import type { MoveDraft, Viewport } from '@ui-sdk/core'
import { usePart, usePrimitive } from '@ui-sdk/react/primitive'
import { Toolbar, ToolbarButton } from '@ui-sdk/react/toolbar'
import type { TableRef } from '@shared/types'
import { FitIcon, ZoomInIcon, ZoomOutIcon } from '@renderer/components/icons'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui-sdk/tooltip'
import { useLayout } from '@renderer/store/layout'
import { useTabs, type DiagramTabState } from '@renderer/store/tabs'
import { canvas, type Positions } from './primitive'
import {
  anchorY,
  boundsOf,
  initialViewport,
  routeLink,
  type LineStyle,
  type Link,
  type Point
} from './model'
import { Overview, OverviewView, World, Zoom } from './parts'
import { TableBox, type DiagramTable } from './TableBox'

// A link with the columns its line attaches to, or null for a table's header (when the column
// isn't among those read). A `faint` one is drawn lighter: one of the many to a hub.
export type DiagramLine = Link & { from: string | null; to: string | null; faint: boolean }

// What the lines are drawn from besides the tables' places: a drag in progress, and the tables
// under the pointer and focused. Kept outside React state so that only the lines render when
// they change, a frame at a time during a drag.
interface Lively {
  draft: MoveDraft | null
  hovered: string | null
  focused: string | null
}

interface LivelyStore {
  get: () => Lively
  set: (changes: Partial<Lively>) => void
  subscribe: (listener: () => void) => () => void
}

function createLively(): LivelyStore {
  let value: Lively = { draft: null, hovered: null, focused: null }
  const listeners = new Set<() => void>()
  return {
    get: () => value,
    set: (changes) => {
      value = { ...value, ...changes }
      for (const listener of listeners) listener()
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
}

type Box = Point & { id: string; width: number; height: number; columns: { name: string }[] }

const boxOf = (table: DiagramTable, at: Point | undefined): Box => ({
  id: table.id,
  x: at?.x ?? 0,
  y: at?.y ?? 0,
  width: table.width,
  height: table.height,
  columns: table.columns
})

function pathOf(
  line: DiagramLine,
  byId: Map<string, Box>,
  boxes: Box[],
  style: LineStyle
): string | null {
  const source = byId.get(line.source)
  const target = byId.get(line.target)
  if (!source || !target) return null
  return routeLink(
    source,
    anchorY(source.columns, line.from),
    target,
    anchorY(target.columns, line.to),
    line.source === line.target,
    boxes,
    style
  )
}

// The foreign keys' lines, under the tables: from a crow's foot at the table that has the key to
// a bar at the table it refers to. They keep their width on screen at any zoom. The lines of the
// table under the pointer and of the focused one are drawn in the accent, over the others.
const Lines = memo(function Lines({
  tables,
  lines,
  positions,
  lively,
  style
}: {
  tables: DiagramTable[]
  lines: DiagramLine[]
  positions: Positions
  lively: LivelyStore
  style: LineStyle
}): React.JSX.Element {
  const { draft, hovered, focused } = useSyncExternalStore(lively.subscribe, lively.get)
  // Every line's path with the tables where they rest. Routing a line around tables takes more
  // work than a curve, so during a drag only the dragged tables' lines are worked out again, a
  // frame at a time; the rest wait for the drop.
  const settled = useMemo(() => {
    const boxes = tables.map((t) => boxOf(t, positions[t.id]))
    const byId = new Map(boxes.map((b) => [b.id, b]))
    return new Map(lines.map((line) => [line.id, pathOf(line, byId, boxes, style)]))
  }, [tables, lines, positions, style])
  const moving = useMemo(() => {
    if (!draft) return null
    const boxes = tables.map((t) => {
      const p = positions[t.id] ?? { x: 0, y: 0 }
      return boxOf(t, draft.keys.includes(t.id) ? { x: p.x + draft.dx, y: p.y + draft.dy } : p)
    })
    return { boxes, byId: new Map(boxes.map((b) => [b.id, b])) }
  }, [tables, positions, draft])
  const drawn = lines.flatMap((line) => {
    const dragged = draft?.keys.includes(line.source) || draft?.keys.includes(line.target)
    const d =
      moving && dragged ? pathOf(line, moving.byId, moving.boxes, style) : settled.get(line.id)
    if (!d) return []
    const lit = [hovered, focused].some((id) => id === line.source || id === line.target)
    return [{ id: line.id, d, look: lit ? 'lit' : line.faint ? 'faint' : 'plain' }]
  })
  return (
    <svg
      aria-hidden
      width={1}
      height={1}
      className="pointer-events-none absolute top-0 left-0 overflow-visible fill-none"
    >
      {(['faint', 'plain', 'lit'] as const).map((look) => (
        <g key={look} className={LOOKS[look]} strokeWidth={look === 'lit' ? 1.75 : 1.25}>
          {drawn
            .filter((line) => line.look === look)
            .map((line) => (
              <path key={line.id} d={line.d} vectorEffect="non-scaling-stroke" />
            ))}
        </g>
      ))}
    </svg>
  )
})

const LOOKS = { faint: 'stroke-muted/30', plain: 'stroke-muted/75', lit: 'stroke-accent' }

const CONTROL =
  'flex h-6 min-w-6 items-center justify-center rounded-[4px] px-1 text-muted outline-none hover:bg-ink/10 hover:text-ink focus-visible:bg-ink/10 focus-visible:text-ink'

function Control({
  label,
  onClick,
  className,
  children
}: {
  label: string
  onClick: () => void
  className?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ToolbarButton aria-label={label} onClick={onClick} className={className ?? CONTROL} />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

// The diagram itself: tables the user drags, on a canvas they pan (drag it, or scroll) and zoom
// (pinch, or scroll with Cmd or Ctrl; +, - and 0). It is Susun's own, built on UI SDK's canvas
// behaviours (see primitive.ts). Where tables were dragged to and the pan and zoom are saved to the
// tab, so they are back when the tab is. Until the user moves it, the view is `initialViewport`'s.
export function Canvas({
  tab,
  tables,
  lines,
  layout
}: {
  tab: DiagramTabState
  tables: DiagramTable[]
  lines: DiagramLine[]
  // Where every table starts: as laid out, or where the user had dragged it.
  layout: Positions
}): React.JSX.Element | null {
  const [positions, setPositions] = useState(layout)
  const [lively] = useState(createLively)
  const updateDiagram = useTabs((s) => s.updateDiagram)
  const openTable = useTabs((s) => s.openTable)
  const lineStyle = useLayout((s) => s.diagramLines)
  const tabId = tab.id

  const boxes = useMemo(
    () =>
      tables.map((t) => ({
        id: t.id,
        ...(positions[t.id] ?? { x: 0, y: 0 }),
        width: t.width,
        height: t.height
      })),
    [tables, positions]
  )
  const bounds = useMemo(() => boundsOf(boxes), [boxes])

  // The pan and zoom are saved once they have rested a moment, and when the diagram goes.
  const pending = useRef<{ viewport: Viewport; timer: number } | null>(null)
  const saveViewport = useCallback((): void => {
    if (!pending.current) return
    window.clearTimeout(pending.current.timer)
    updateDiagram(tabId, { viewport: pending.current.viewport })
    pending.current = null
  }, [tabId, updateDiagram])
  useEffect(() => saveViewport, [saveViewport])

  const own = tables.find((t) => t.own)?.id ?? tables[0]?.id ?? ''
  const prefer = tab.scope === 'all' ? 'overview' : 'read'
  const handle = usePrimitive(canvas, {
    positions,
    onPositionsChange: (next) => {
      const moved: Positions = {}
      for (const [id, p] of Object.entries(next)) {
        if (p.x !== positions[id]?.x || p.y !== positions[id]?.y) moved[id] = p
      }
      setPositions(next)
      // From the store, since a move may end after another one has saved.
      const current = useTabs.getState().tabs.find((t) => t.id === tabId)
      const saved = current?.type === 'diagram' ? current.positions : undefined
      updateDiagram(tabId, { positions: { ...saved, ...moved } })
    },
    defaultViewport: tab.viewport,
    onViewportChange: (viewport) => {
      if (pending.current) window.clearTimeout(pending.current.timer)
      pending.current = { viewport, timer: window.setTimeout(saveViewport, 300) }
    },
    open: (frame) => initialViewport(boxes, own, frame, prefer),
    onDraftChange: (draft) => lively.set({ draft })
  })

  const onOpen = useCallback((table: TableRef) => openTable(table), [openTable])
  const onLit = useCallback(
    (how: 'hovered' | 'focused', id: string | null) => lively.set({ [how]: id }),
    [lively]
  )
  const { api } = handle

  return usePart(
    handle,
    'root',
    {},
    {
      role: 'group',
      'aria-label': 'ER diagram',
      className:
        'er-canvas group/canvas absolute inset-0 cursor-grab bg-canvas outline-none active:cursor-grabbing data-panning:cursor-grabbing',
      children: (
        <>
          <World>
            <Lines
              tables={tables}
              lines={lines}
              positions={positions}
              lively={lively}
              style={lineStyle}
            />
            {tables.map((t) => (
              <TableBox key={t.id} item={t} onOpen={onOpen} onLit={onLit} />
            ))}
          </World>
          <Toolbar
            aria-label="Zoom"
            className="absolute bottom-3 left-3 flex cursor-default items-center gap-0.5 rounded-[6px] border border-line bg-surface p-0.5 shadow-sm"
          >
            <Control label="Zoom out" onClick={() => api.viewport.zoomBy(1 / 1.25)}>
              <ZoomOutIcon />
            </Control>
            <Control
              label="Zoom to 100%"
              onClick={() => api.viewport.zoomTo(1)}
              className={`${CONTROL} w-11 text-[11px] tabular-nums`}
            >
              <Zoom>{({ percent }) => `${percent}%`}</Zoom>
            </Control>
            <Control label="Zoom in" onClick={() => api.viewport.zoomBy(1.25)}>
              <ZoomInIcon />
            </Control>
            <Control label="Fit in view" onClick={() => api.fit(bounds)}>
              <FitIcon />
            </Control>
          </Toolbar>
          {/* An overview helps find the way around a large diagram; a small one is all in view. */}
          {tables.length > 8 && (
            <Overview
              role="img"
              aria-label="Overview"
              viewBox={`${bounds.left - 40} ${bounds.top - 40} ${bounds.right - bounds.left + 80} ${bounds.bottom - bounds.top + 80}`}
              className="absolute right-3 bottom-3 h-[110px] w-[160px] cursor-pointer rounded-[6px] border border-line bg-surface/90 shadow-sm"
            >
              {boxes.map((b) => (
                <rect
                  key={b.id}
                  x={b.x}
                  y={b.y}
                  width={b.width}
                  height={b.height}
                  rx={12}
                  className={b.id === own ? 'fill-accent/60' : 'fill-muted/40'}
                />
              ))}
              <OverviewView
                className="fill-accent/10 stroke-accent"
                strokeWidth={1}
                vectorEffect="non-scaling-stroke"
              />
            </Overview>
          )}
        </>
      )
    },
    'div'
  )
}
