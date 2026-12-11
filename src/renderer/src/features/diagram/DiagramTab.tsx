import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ColumnInfo, ForeignKeyInfo, TableRef } from '@shared/types'
import { LinesIcon, RefreshIcon, ResetLayoutIcon } from '@renderer/components/icons'
import {
  Menu,
  MenuContent,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger
} from '@renderer/components/ui-sdk/menu'
import { useLayout } from '@renderer/store/layout'
import { Button, IconButton, Segmented } from '@renderer/components/ui'
import { useSession } from '@renderer/store/session'
import {
  useTabs,
  type DiagramScope,
  type DiagramTabChanges,
  type DiagramTabState
} from '@renderer/store/tabs'
import { Canvas, type DiagramLine } from './Canvas'
import type { Positions } from './primitive'
import {
  HUB_FROM,
  LINE_STYLES,
  layout,
  linksAmong,
  nodeSize,
  referencesOf,
  tableKey,
  tablesToShow
} from './model'
import type { DiagramTable } from './TableBox'

// What the diagram draws: the tables with their columns, and the foreign keys among them. `id`
// is new for each load, so the canvas starts afresh with it.
interface Model {
  id: number
  tables: { table: TableRef; columns: ColumnInfo[] }[]
  keys: ForeignKeyInfo[]
}

type Loaded = Model | { error: string }

let loads = 0

async function load(connectionId: string, table: TableRef, scope: DiagramScope): Promise<Model> {
  const [tables, keys] = await Promise.all([
    window.api.db.listTables(connectionId),
    window.api.db.listForeignKeys(connectionId)
  ])
  const name = table.schema ? `${table.schema}.${table.name}` : table.name
  const there = tables.some(
    (t) => t.name === table.name && (t.schema ?? null) === (table.schema ?? null)
  )
  if (!there) throw new Error(`There’s no table “${name}” in the database any more.`)
  const shown = tablesToShow(table, scope, tables, keys)
  const columns = await window.api.db.listColumnsOf(connectionId, shown)
  return { id: ++loads, tables: shown.map((t, i) => ({ table: t, columns: columns[i] })), keys }
}

// The tables with their sizes, where the layout puts them (aiming for the pane's shape, `aspect`),
// and the lines between them.
function build(
  model: Model,
  own: TableRef,
  aspect: number
): { tables: DiagramTable[]; lines: DiagramLine[]; positions: Positions } {
  const ownKey = tableKey(own)
  const tables = model.tables.map((t): DiagramTable => ({
    ...t,
    id: tableKey(t.table),
    // As estimated, which is exact for the height (its rows are of fixed height), and the width
    // the box is given.
    ...nodeSize(t.table, t.columns),
    own: tableKey(t.table) === ownKey,
    references: referencesOf(t.table, model.keys)
  }))
  const links = linksAmong(
    model.tables.map((t) => t.table),
    model.keys
  )
  const columnsOf = new Map(tables.map((t) => [t.id, new Set(t.columns.map((c) => c.name))]))
  const attach = (table: string, column: string | undefined): string | null =>
    column !== undefined && columnsOf.get(table)?.has(column) ? column : null
  const referrers = new Map<string, number>()
  for (const l of links) referrers.set(l.target, (referrers.get(l.target) ?? 0) + 1)
  const lines = links.map((l) => ({
    ...l,
    from: attach(l.source, l.key.columns[0]),
    to: attach(l.target, l.key.referencedColumns[0]),
    faint: (referrers.get(l.target) ?? 0) > HUB_FROM && l.source !== ownKey && l.target !== ownKey
  }))
  return { tables, lines, positions: Object.fromEntries(layout(tables, links, aspect)) }
}

// An ER diagram's tab: the tables around its table (or every table in its schema), with their
// columns, and a line for each foreign key between them, from a crow's foot at the table that has
// the key to a bar at the table it refers to. Tables can be dragged, and double-clicking one (or
// Enter) opens its data. Where tables were dragged and the pan and zoom are kept in the tab.
export function DiagramTab({
  tab,
  connectionId
}: {
  tab: DiagramTabState
  connectionId: string
}): React.JSX.Element {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [reloads, setReloads] = useState(0)
  const [reloading, setReloading] = useState(false)
  // Goes up with Reset layout, which draws the canvas afresh.
  const [layouts, setLayouts] = useState(0)
  const reconnects = useSession((s) => s.reconnects)
  const updateDiagram = useTabs((s) => s.updateDiagram)
  const lineStyle = useLayout((s) => s.diagramLines)
  const setLineStyle = useLayout((s) => s.setDiagramLines)
  const { schema, name } = tab.table
  const scope = tab.scope

  useEffect(() => {
    let current = true
    load(connectionId, { schema, name }, scope).then(
      (model) => {
        if (!current) return
        setLoaded(model)
        setReloading(false)
      },
      (err: Error) => {
        if (!current) return
        setLoaded({ error: err.message })
        setReloading(false)
      }
    )
    return () => {
      current = false
    }
  }, [connectionId, schema, name, scope, reloads, reconnects])

  const model = loaded && 'tables' in loaded ? loaded : null
  // Laid out once per load; the tables the user moved are put back where they left them.
  // The pane's shape as the tab opened, which the layout aims for. Measured once: a diagram isn't
  // laid out again because its pane was resized.
  const [aspect, setAspect] = useState<number | null>(null)
  const measure = useCallback((el: HTMLDivElement | null): void => {
    if (el && el.clientHeight > 0) {
      const shape = Math.max(0.6, Math.min(3, el.clientWidth / el.clientHeight))
      setAspect((was) => was ?? shape)
    }
  }, [])
  const built = useMemo(
    () => model && aspect !== null && build(model, { schema, name }, aspect),
    [model, schema, name, aspect]
  )

  const reload = (): void => {
    setReloading(true)
    setReloads((n) => n + 1)
  }

  const change = (changes: DiagramTabChanges): void => updateDiagram(tab.id, changes)

  return (
    <div className="flex h-full flex-col bg-surface">
      {/* In a narrow pane the header drops the "ER diagram" label and the count, so the buttons
          keep their room (a container query on the header's own width). */}
      <div className="@container flex h-10 shrink-0 items-center gap-3 border-b border-line px-3">
        <h2 className="min-w-0 truncate font-semibold select-text">
          <span className="hidden font-normal text-muted @lg:inline">ER diagram: </span>
          {schema && <span className="font-normal text-muted">{schema}.</span>}
          {name}
        </h2>
        {model && (
          <span className="hidden shrink-0 text-[12px] text-muted @2xl:inline">
            {model.tables.length} {model.tables.length === 1 ? 'table' : 'tables'}
          </span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <Segmented
            legend="Show"
            hideLegend
            value={scope}
            options={[
              { value: 'related', label: 'Related' },
              { value: 'all', label: schema ? 'Whole schema' : 'All tables' }
            ]}
            // Another set of tables is laid out afresh.
            onChange={(next) => change({ scope: next, positions: undefined, viewport: undefined })}
          />
          <Menu>
            <MenuTrigger
              render={
                <IconButton label="Lines" tooltip="How the lines are drawn" className="ml-2">
                  <LinesIcon />
                </IconButton>
              }
            />
            <MenuContent align="end" aria-label="Lines">
              <MenuRadioGroup
                value={lineStyle}
                onValueChange={(style) => {
                  const chosen = LINE_STYLES.find((l) => l === style)
                  if (chosen) setLineStyle(chosen)
                }}
              >
                <MenuRadioItem value="angled" closeOnSelect>
                  Right-angled, around tables
                </MenuRadioItem>
                <MenuRadioItem value="curved" closeOnSelect>
                  Curved, straight across
                </MenuRadioItem>
              </MenuRadioGroup>
            </MenuContent>
          </Menu>
          <IconButton
            label="Reset layout"
            tooltip="Lay the tables out again, and fit them in view"
            onClick={() => {
              change({ positions: undefined, viewport: undefined })
              setLayouts((n) => n + 1)
            }}
          >
            <ResetLayoutIcon />
          </IconButton>
          <IconButton label="Reload" onClick={reload} disabled={reloading}>
            <RefreshIcon />
          </IconButton>
        </div>
      </div>
      <div ref={measure} className="relative min-h-0 flex-1 bg-canvas">
        {loaded === null && (
          <p className="px-5 py-3 text-[12px] text-muted">Loading the diagram…</p>
        )}
        {loaded && 'error' in loaded && (
          <div className="flex flex-col items-start gap-2 px-5 py-3">
            <p className="text-[12px] text-danger select-text">{loaded.error}</p>
            <Button onClick={reload} disabled={reloading}>
              Try again
            </Button>
          </div>
        )}
        {built && (
          <Canvas
            key={`${model?.id}:${layouts}`}
            tab={tab}
            tables={built.tables}
            lines={built.lines}
            layout={{ ...built.positions, ...tab.positions }}
          />
        )}
      </div>
    </div>
  )
}
